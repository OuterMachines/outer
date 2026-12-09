import { useResource } from "@outer/constellation/react-dom"
import {
  managedPathDenial,
  managedSummaryDenial,
} from "@outer/gate/contracts/managed-policy"
import { ManagedControl, useManagedPolicySummary } from "#managed-control"
import type {
  AccountAgent,
  AccountAgentHarness,
  AccountAgents,
} from "@outer/gate/contracts/account-settings"
import type { DictationSelectionSchema } from "@outer/gate/contracts/dictation-transcription"
import type { ImageSelectionSchema } from "@outer/gate/contracts/images"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import {
  harnessOptionOn,
  type ProcessorSetupEntry,
} from "@outer/gate/contracts/processor-setup"
import {
  Button,
  ChoiceInput,
  PluginMark,
  ProgressBar,
  SettingsGroup,
  SettingsGroupSkeleton,
  SettingsPage,
  SettingsRow,
  SettingsSkeleton,
  Stack,
  Text,
  TextInput,
  AgentHarnessPanes,
  AgentModelList,
  HarnessSetupDialog,
  SettingsPicker,
  type AgentHarnessEntry,
  type SettingsPickerGroup,
  type SettingsPickerOption,
  type HarnessSetupSignIn,
  type HarnessTile,
} from "@outer/ui-react"
import type { Types } from "effect"
import { useState } from "react"
import { OuterComputerSetupResource } from "#computer-setup-data"
import { OuterDictationResource } from "#dictation-data"
import { OuterImageServicesResource } from "#image-services-data"
import { OuterSignupPolicyResource } from "#signup-policy-data"
import {
  type AgentModel,
  type AgentModelCatalog as Catalog,
  agentVoices,
  approvalModels as agentApprovalModels,
  catalogModels,
  modelKey,
  modelProvider,
  offeredModels,
  tupleFor,
  voiceModels as agentVoiceModels,
  withVoiceModel,
} from "#internal/agent-models"
import { seededAgent } from "#internal/agent-seed"
import { usePluginImages } from "#internal/plugin-images"
import { OuterPluginsResource } from "#internal/plugins"
import { useOuterRootViewNavigation } from "#internal/root-view-navigation"
import { OuterSetupMainResource } from "#internal/setup"
import type {
  SetupMainSpace,
  SetupProcessorsCommand,
} from "#internal/setup-contract"
import { pluginPageQuery } from "#plugins"
import { useProviderConnections } from "#provider-connections"
import type { ProviderConnectionsSnapshot } from "#provider-connections-data"
import { harnessDownload, monogramFor, useAgentRuntimeControls } from "#setup"

type Provider = ProviderConnectionsSnapshot["providers"][number]
type Login = NonNullable<Provider["accounts"]>[number]
type DictationSelection = typeof DictationSelectionSchema.Type
type ImageSelection = typeof ImageSelectionSchema.Type
type AgentsView =
  | { readonly kind: "list" }
  | { readonly kind: "agent"; readonly agentId: string }
type HarnessSetupMode = { readonly kind: "add"; readonly agentId: string }

const listOrAgent = (agentId: string | undefined): AgentsView =>
  agentId === undefined ? { kind: "list" } : { kind: "agent", agentId }

const NEW_SIGN_IN = "__new_sign_in__"
const SKIP_SIGN_IN = "__skip_sign_in__"
const NO_LOGIN = "__no_login__"
const OFF = "__off__"
const MODEL_DEFAULT = "__model_default__"
const STANDARD = "__standard__"
const NO_DICTATION = "__none__"
const SERVICE_DEFAULT = "__service_default__"

const agentIdFor = (name: string, taken: ReadonlySet<string>) => {
  const base =
    name
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 48) || "agent"
  if (!taken.has(base)) return base
  let index = 2
  while (taken.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

const capitalized = (value: string) =>
  value.length === 0
    ? value
    : `${value.charAt(0).toLocaleUpperCase()}${value.slice(1)}`

const choiceKey = (processorId: string, model: { readonly modelKey: string }) =>
  JSON.stringify([processorId, model.modelKey])

const executionKey = (execution: ExecutionSelectionTuple | undefined) =>
  execution === undefined
    ? OFF
    : JSON.stringify([execution.processorId, modelKey(execution.modelRouteRef)])

const loginsFor = (
  providers: ReadonlyArray<Provider>,
  providerId: string,
): ReadonlyArray<Login> =>
  providers.flatMap((provider) =>
    (provider.accounts ?? []).filter(
      (login) => login.providerId === providerId && login.connected,
    ),
  )

const effectiveLogin = (
  logins: ReadonlyArray<Login>,
  harness: AccountAgentHarness,
): Login | undefined => {
  const usable = logins.filter(
    (login) => harness.accounts?.[login.accountProviderId] !== null,
  )
  return (
    usable.find(
      (login) =>
        harness.accounts?.[login.accountProviderId] === login.accountId,
    ) ?? usable[0]
  )
}

const pluginPageOf = (
  providers: ReadonlyArray<Provider>,
  providerId: string,
) => {
  const plugin = providers.find(
    (provider) => provider.id === providerId,
  )?.sourcePlugin
  return plugin === undefined
    ? "its plugin's page"
    : `the ${plugin.name} plugin's page`
}

const loginLabel = (login: Login, logins: ReadonlyArray<Login>) =>
  login.label ??
  (logins.length === 1
    ? "Signed in"
    : `Login ${logins.indexOf(login) + 1} of ${logins.length}`)

const loginLine = (
  providerName: string,
  login: Login,
  logins: ReadonlyArray<Login>,
) =>
  login.reconnectRequired
    ? `${providerName} sign-in expired`
    : `${providerName} · ${loginLabel(login, logins)}`

const signInProviders = (entry: ProcessorSetupEntry | undefined) =>
  entry === undefined
    ? []
    : entry.signIn.connections.filter(
        (connection, index, all) =>
          all.findIndex(
            (other) => other.providerId === connection.providerId,
          ) === index,
      )

const usedFirst = <C extends { readonly providerId: string }>(
  connections: ReadonlyArray<C>,
  harness: AccountAgentHarness,
) => [
  ...connections.filter((connection) => connection.providerId === harness.use),
  ...connections.filter((connection) => connection.providerId !== harness.use),
]

const withAccount = (
  harness: AccountAgentHarness,
  family: string,
  accountId: string | null | undefined,
): AccountAgentHarness => {
  const { [family]: _previous, ...others } = harness.accounts ?? {}
  const accounts =
    accountId === undefined ? others : { ...others, [family]: accountId }
  const { accounts: _accounts, ...rest } = harness
  return Object.keys(accounts).length === 0 ? rest : { ...rest, accounts }
}

const withOption = (
  harness: AccountAgentHarness,
  option: string,
  on: boolean,
): AccountAgentHarness => ({
  ...harness,
  options: { ...harness.options, [option]: on },
})

const harnessTile = (
  entry: ProcessorSetupEntry,
  images: ReadonlyMap<string, string>,
  names: ReadonlyArray<string>,
): HarnessTile => {
  const tile: Types.Mutable<HarnessTile> = {
    id: entry.processorId ?? entry.pluginId,
    name: entry.displayName,
    monogram: monogramFor(entry.displayName, names),
  }
  const image = images.get(entry.pluginId)
  if (image !== undefined) tile.image = image
  const download = harnessDownload(entry)
  const detail =
    download === undefined
      ? (entry.runnable.version ?? entry.runnable.summary)
      : (download.failure ?? `Downloading · ${download.detail}`)
  if (detail !== null) tile.detail = detail
  return tile
}

const withRole = (
  agent: AccountAgent,
  role: "default" | "permission",
  execution: ExecutionSelectionTuple | undefined,
): AccountAgent => {
  const { [role]: _previous, ...rest } = agent
  const next: Types.Mutable<AccountAgent> = { ...rest }
  if (execution !== undefined) next[role] = execution
  return next
}

const agentSummary = (
  agent: AccountAgent,
  harnesses: ReadonlyArray<ProcessorSetupEntry>,
  providers: ReadonlyArray<Provider>,
) =>
  agent.harnesses
    .map((harness) => {
      const entry = harnesses.find(
        (candidate) => candidate.processorId === harness.processorId,
      )
      const name = entry?.displayName ?? harness.processorId
      const login = usedFirst(signInProviders(entry), harness)
        .map((connection) => {
          const logins = loginsFor(providers, connection.providerId)
          const chosen = effectiveLogin(logins, harness)
          return chosen === undefined
            ? undefined
            : chosen.reconnectRequired
              ? `${connection.providerName} sign-in expired`
              : loginLabel(chosen, logins)
        })
        .find((label) => label !== undefined)
      return login === undefined ? name : `${name} · ${login}`
    })
    .join(", ")

const dictationChoices = (
  selection: DictationSelection | undefined,
  current: string | null | undefined,
  settingUpPlugins: ReadonlySet<string>,
): ReadonlyArray<SettingsPickerOption> => [
  { value: NO_DICTATION, label: "None" },
  ...(selection?.services ?? []).map(
    (service): SettingsPickerOption =>
      service.status === "available" && service.available !== false
        ? { value: service.dictationServiceId, label: service.displayName }
        : service.dictationServiceId === current
          ? {
              value: service.dictationServiceId,
              label: `${service.displayName} (unavailable)`,
            }
          : {
              value: service.dictationServiceId,
              label: service.displayName,
              detail: settingUpPlugins.has(service.pluginId)
                ? "Setting up"
                : "Unavailable",
              disabled: true,
            },
  ),
]

const imageServiceChoices = (
  selection: ImageSelection | undefined,
  current: string | null | undefined,
): ReadonlyArray<SettingsPickerOption> => [
  { value: NO_DICTATION, label: "None" },
  ...(selection?.services ?? []).map(
    (service): SettingsPickerOption =>
      service.available
        ? { value: service.imageServiceId, label: service.displayName }
        : service.imageServiceId === current
          ? {
              value: service.imageServiceId,
              label: `${service.displayName} (unavailable)`,
            }
          : {
              value: service.imageServiceId,
              label: service.displayName,
              detail: "Unavailable",
              disabled: true,
            },
  ),
]

export function AgentsPage({ agentId }: { readonly agentId?: string }) {
  const runtimes = useAgentRuntimeControls()
  const connections = useProviderConnections()
  const navigation = useOuterRootViewNavigation()
  const plugins = useResource(OuterPluginsResource, { version: 1 })
  const catalogKey = JSON.stringify([
    Object.values(connections.snapshot?.agents ?? {})
      .flatMap((agent) => agent.harnesses.map((harness) => harness.processorId))
      .toSorted(),
    (connections.snapshot?.providers ?? [])
      .filter((provider) => provider.connected)
      .map((provider) => provider.id)
      .toSorted(),
    (runtimes.snapshot?.status.processors ?? [])
      .filter((entry) => entry.installed || entry.enabled)
      .map((entry) => entry.pluginId)
      .toSorted(),
    (runtimes.snapshot?.status.processors ?? [])
      .filter((entry) => entry.runnable.state === "ready")
      .map((entry) => entry.pluginId)
      .toSorted(),
  ])
  const main = useResource(OuterSetupMainResource, {
    version: 1,
    refreshKey: `agents:${catalogKey}`,
    models: "all",
  })
  const [lastExecution, setLastExecution] =
    useState<SetupMainSpace["execution"]>(null)
  const computerSetup = useResource(OuterComputerSetupResource, { version: 1 })
  const setupPlugins =
    computerSetup.status === "ready" || computerSetup.status === "refreshing"
      ? computerSetup.value.plugins
      : []
  const settingUpPlugins = new Set(
    setupPlugins
      .filter((plugin) =>
        plugin.computers.some((computer) => computer.state === "setting_up"),
      )
      .map((plugin) => plugin.pluginId),
  )
  const dictation = useResource(OuterDictationResource, {
    version: 1,
    refreshKey: JSON.stringify([
      plugins.status === "ready" || plugins.status === "refreshing"
        ? plugins.value.installed.toSorted()
        : [],
      setupPlugins
        .map(
          (plugin) =>
            `${plugin.pluginId}:${plugin.computers.some((computer) => computer.state === "ready")}`,
        )
        .toSorted(),
    ]),
  })
  const [lastDictation, setLastDictation] = useState<DictationSelection>()
  const imageServices = useResource(OuterImageServicesResource, {
    version: 1,
    refreshKey: JSON.stringify([
      plugins.status === "ready" || plugins.status === "refreshing"
        ? plugins.value.installed.toSorted()
        : [],
      (connections.snapshot?.providers ?? [])
        .filter((provider) => provider.connected)
        .map((provider) => provider.id)
        .toSorted(),
    ]),
  })
  const [lastImageServices, setLastImageServices] = useState<ImageSelection>()
  const signupPolicy = useResource(OuterSignupPolicyResource, { version: 1 })
  const member =
    (signupPolicy.status === "ready" || signupPolicy.status === "refreshing") &&
    signupPolicy.value.access === "not-admin"
  const [view, setView] = useState(listOrAgent(agentId))
  const [requestedAgent, setRequestedAgent] = useState(agentId)
  if (agentId !== requestedAgent) {
    setRequestedAgent(agentId)
    setView(listOrAgent(agentId))
  }
  const [setup, setSetup] = useState<HarnessSetupMode>()
  const images = usePluginImages()
  const loadedExecution =
    main.status === "ready" || main.status === "refreshing"
      ? main.value.execution
      : null
  if (loadedExecution !== null && loadedExecution !== lastExecution)
    setLastExecution(loadedExecution)
  const execution = loadedExecution ?? lastExecution
  const loadedDictation =
    dictation.status === "ready" || dictation.status === "refreshing"
      ? dictation.value
      : undefined
  if (loadedDictation !== undefined && loadedDictation !== lastDictation)
    setLastDictation(loadedDictation)
  const dictationSelection = loadedDictation ?? lastDictation
  const loadedImageServices =
    imageServices.status === "ready" || imageServices.status === "refreshing"
      ? imageServices.value
      : undefined
  if (
    loadedImageServices !== undefined &&
    loadedImageServices !== lastImageServices
  )
    setLastImageServices(loadedImageServices)
  const imageSelection = loadedImageServices ?? lastImageServices
  const harnesses = (runtimes.snapshot?.status.processors ?? []).filter(
    (entry) =>
      entry.processorId !== null &&
      (entry.installed ||
        entry.enabled ||
        (!member && entry.runnable.state === "ready")),
  )
  const snapshot = connections.snapshot
  const providers = snapshot?.providers ?? []
  const agents = snapshot?.agents ?? {}
  const names = harnesses.map((entry) => entry.displayName)
  const markOf = (agent: AccountAgent) => {
    const entry = harnesses.find(
      (candidate) => candidate.processorId === agent.harnesses[0]?.processorId,
    )
    return (
      <PluginMark
        size={28}
        image={entry === undefined ? undefined : images.get(entry.pluginId)}
        monogram={monogramFor(agent.name, names)}
      />
    )
  }
  const save = (next: AccountAgents) =>
    connections.onCommand({ kind: "save_agents", agents: next })
  const openAccounts = (providerId: string) => {
    const plugin = providers.find(
      (provider) => provider.id === providerId,
    )?.sourcePlugin
    const listing =
      plugin === undefined ||
      (plugins.status !== "ready" && plugins.status !== "refreshing")
        ? undefined
        : plugins.value.sections
            .flatMap((section) => section.plugins)
            .find(
              (candidate) => (candidate.pluginId ?? candidate.id) === plugin.id,
            )
    navigation.open(
      "/plugins",
      listing === undefined ? "" : pluginPageQuery(listing.id),
    )
  }
  const setupAgent = setup === undefined ? undefined : agents[setup.agentId]
  const setupDialog =
    setup === undefined || setupAgent === undefined ? null : (
      <HarnessSetup
        key={setup.agentId}
        agent={setupAgent}
        harnesses={harnesses}
        providers={providers}
        images={images}
        names={names}
        pending={connections.pending}
        onBrowse={() => {
          setSetup(undefined)
          navigation.open("/plugins", "")
        }}
        onClose={() => setSetup(undefined)}
        onSubmit={(result) => {
          const agentId = setup.agentId
          const existing = agents[agentId] ?? setupAgent
          const next: AccountAgent = {
            ...existing,
            harnesses: [...existing.harnesses, ...result.harnesses],
          }
          const first = offeredModels(next, execution?.processors ?? [])[0]
          save({
            ...agents,
            [agentId]:
              next.default === undefined && first !== undefined
                ? withRole(next, "default", tupleFor(first))
                : next,
          })
          const uninstalled = result.harnesses.flatMap((harness) => {
            const entry = harnesses.find(
              (candidate) => candidate.processorId === harness.processorId,
            )
            return entry === undefined || entry.installed
              ? []
              : [entry.pluginId]
          })
          if (uninstalled.length > 0)
            runtimes.onCommand({
              kind: "download_plugins",
              pluginIds: uninstalled,
            })
          setSetup(undefined)
          setView({ kind: "agent", agentId })
          if (result.signInProviderId !== undefined)
            openAccounts(result.signInProviderId)
        }}
      />
    )

  if (snapshot === undefined || runtimes.snapshot === undefined)
    return (
      <SettingsPage
        title="Agents"
        description="Each agent is one or more harnesses, the account each uses, and the models it offers."
      >
        {connections.failed || runtimes.loadFailed ? (
          <Text tone="critical">
            Your agents could not be loaded. Reopen this page to try again.
          </Text>
        ) : (
          <SettingsSkeleton label="Loading agents">
            <SettingsGroupSkeleton
              rows={[
                { leading: "mark", control: "button" },
                { leading: "mark", control: "button" },
              ]}
            />
          </SettingsSkeleton>
        )}
      </SettingsPage>
    )

  const opened = view.kind === "agent" ? agents[view.agentId] : undefined
  if (view.kind === "agent" && opened !== undefined)
    return (
      <>
        <AgentDetail
          agentId={view.agentId}
          agent={opened}
          agents={agents}
          harnesses={harnesses}
          providers={providers}
          catalog={execution?.processors ?? []}
          dictation={dictationSelection}
          imageServices={imageSelection}
          settingUpPlugins={settingUpPlugins}
          images={images}
          names={names}
          pending={connections.pending}
          failed={connections.failed}
          onBack={() => setView({ kind: "list" })}
          onSave={save}
          installing={runtimes.pending}
          onInstall={(pluginId) =>
            runtimes.onCommand({
              kind: "download_plugins",
              pluginIds: [pluginId],
            })
          }
          onRetryDownload={runtimes.onCommand}
          onAddHarness={() => setSetup({ kind: "add", agentId: view.agentId })}
          onAddAccount={openAccounts}
          onDelete={() => {
            const { [view.agentId]: _removed, ...rest } = agents
            save(rest)
            setView({ kind: "list" })
          }}
        />
        {setupDialog}
      </>
    )

  const listed = Object.entries(agents).sort(([, left], [, right]) =>
    left.name.localeCompare(right.name),
  )
  const seed =
    listed.length === 0 && execution !== null
      ? seededAgent({ name: "Default", setup: execution })
      : undefined
  return (
    <SettingsPage
      title="Agents"
      description="Each agent is one or more harnesses, the account each uses, its models, its default, approval and voice models, its dictation and its images. Each Space uses one agent. You add accounts on their plugins' pages."
      action={
        <Button
          size="settings"
          variant="native"
          onPress={() => {
            const taken = new Set(
              Object.values(agents).map((agent) => agent.name),
            )
            let name = "New agent"
            for (let index = 2; taken.has(name); index += 1)
              name = `New agent ${index}`
            const agentId = agentIdFor(name, new Set(Object.keys(agents)))
            save({ ...agents, [agentId]: { name, harnesses: [] } })
            setView({ kind: "agent", agentId })
          }}
        >
          New agent
        </Button>
      }
    >
      {connections.failed ? (
        <Text tone="critical">
          Your agents could not be saved. Please try again.
        </Text>
      ) : null}
      {listed.length === 0 ? (
        <SettingsGroup label="Your agents" variant="page">
          <SettingsRow
            variant="page"
            title={
              seed === undefined
                ? "No agents yet"
                : "Start from your Main Space's settings"
            }
            description={
              harnesses.length === 0
                ? "Install a harness such as Codex or Claude Code from Plugins, then make an agent with it."
                : seed === undefined
                  ? "Make one with New agent, then choose it in each Space's settings."
                  : "Makes an agent called Default with the harnesses, models, default, approval and voice models Main uses now. Choose it in each Space's side panel."
            }
            control={
              seed === undefined
                ? { kind: "value", value: "" }
                : {
                    kind: "custom",
                    node: (
                      <Button
                        size="settings"
                        variant="native"
                        disabled={connections.pending}
                        onPress={() => {
                          save({ default: seed })
                          setView({ kind: "agent", agentId: "default" })
                        }}
                      >
                        Make agent
                      </Button>
                    ),
                  }
            }
          />
        </SettingsGroup>
      ) : (
        <SettingsGroup label="Your agents" variant="page">
          {listed.map(([agentId, agent]) => (
            <SettingsRow
              key={agentId}
              variant="page"
              leading={markOf(agent)}
              title={agent.name}
              description={agentSummary(agent, harnesses, providers)}
              control={{ kind: "navigate" }}
              onPress={() => setView({ kind: "agent", agentId })}
            />
          ))}
        </SettingsGroup>
      )}
      <SettingsGroup label="More harnesses" variant="page">
        <SettingsRow
          variant="page"
          title="Browse plugins"
          description="Harnesses such as Codex, Claude Code, Pi and OpenCode are plugins. Install one, then add it to an agent."
          control={{ kind: "navigate" }}
          onPress={() => navigation.open("/plugins", "")}
        />
      </SettingsGroup>
      {setupDialog}
    </SettingsPage>
  )
}

function HarnessSetup({
  agent,
  harnesses,
  providers,
  images,
  names,
  pending,
  onBrowse,
  onClose,
  onSubmit,
}: {
  readonly agent: AccountAgent
  readonly harnesses: ReadonlyArray<ProcessorSetupEntry>
  readonly providers: ReadonlyArray<Provider>
  readonly images: ReadonlyMap<string, string>
  readonly names: ReadonlyArray<string>
  readonly pending: boolean
  readonly onBrowse: () => void
  readonly onClose: () => void
  readonly onSubmit: (result: {
    readonly harnesses: ReadonlyArray<AccountAgentHarness>
    readonly signInProviderId: string | undefined
  }) => void
}) {
  const [step, setStep] = useState<"harness" | "sign-in">("harness")
  const [chosen, setChosen] = useState<ReadonlyArray<string>>([])
  const [logins, setLogins] = useState<Readonly<Record<string, string>>>({})
  const inAgent = new Set(agent.harnesses.map((harness) => harness.processorId))
  const available = harnesses.filter(
    (entry) => entry.processorId !== null && !inAgent.has(entry.processorId),
  )
  const setups = chosen.flatMap((processorId) => {
    const entry = available.find(
      (candidate) => candidate.processorId === processorId,
    )
    if (entry === undefined) return []
    const connections = signInProviders(entry)
    const existing = connections.flatMap((connection) => {
      const providerLogins = loginsFor(providers, connection.providerId)
      return providerLogins.map((candidate) => ({
        value: JSON.stringify(["login", candidate.connectionId]),
        label: loginLine(connection.providerName, candidate, providerLogins),
        login: candidate,
      }))
    })
    const fresh = connections.map((connection) => ({
      value: JSON.stringify(["new", connection.providerId]),
      label:
        connections.length === 1
          ? `Add an account on ${pluginPageOf(providers, connection.providerId)}`
          : `Add a ${connection.providerName} account on ${pluginPageOf(providers, connection.providerId)}`,
      providerId: connection.providerId,
    }))
    const value =
      logins[processorId] ??
      existing[0]?.value ??
      fresh[0]?.value ??
      SKIP_SIGN_IN
    return [{ processorId, connections, existing, fresh, value }]
  })
  const signIns: ReadonlyArray<HarnessSetupSignIn> = setups.flatMap((setup) =>
    setup.connections.length === 0
      ? []
      : [
          {
            id: setup.processorId,
            label: "Account",
            description:
              setup.existing.length === 0
                ? "Its plugin's page opens after this step, where you add the account. You can change it on the agent's page."
                : "An account can be used by several agents.",
            value: setup.value,
            choices: [
              ...setup.existing.map(({ value, label }) => ({ value, label })),
              ...setup.fresh.map(({ value, label }) => ({ value, label })),
              { value: SKIP_SIGN_IN, label: "Skip for now" },
            ],
          },
        ],
  )
  const finishing =
    step === "sign-in" || (chosen.length > 0 && signIns.length === 0)
  const finish = () => {
    if (setups.length === 0) return
    onSubmit({
      harnesses: setups.map((setup) => {
        const picked = setup.existing.find(
          (candidate) => candidate.value === setup.value,
        )
        if (picked !== undefined)
          return withAccount(
            { processorId: setup.processorId },
            picked.login.accountProviderId,
            picked.login.accountId,
          )
        if (setup.value !== SKIP_SIGN_IN)
          return { processorId: setup.processorId }
        return [
          ...new Set(
            setup.existing.map(
              (candidate) => candidate.login.accountProviderId,
            ),
          ),
        ].reduce<AccountAgentHarness>(
          (harness, family) => withAccount(harness, family, null),
          { processorId: setup.processorId },
        )
      }),
      signInProviderId: setups
        .flatMap((setup) =>
          setup.fresh.filter((candidate) => candidate.value === setup.value),
        )
        .map((candidate) => candidate.providerId)[0],
    })
  }
  return (
    <HarnessSetupDialog
      title={`Add harnesses to ${agent.name}`}
      description={
        step === "harness"
          ? "Choose the harnesses to add. Their models join this agent's list."
          : "Choose the account each harness uses."
      }
      tiles={available.map((candidate) =>
        harnessTile(candidate, images, names),
      )}
      selectedIds={chosen}
      step={step}
      signIns={signIns}
      submitLabel={finishing ? "Add harnesses" : "Continue"}
      pending={pending}
      onToggle={(processorId) =>
        setChosen((previous) =>
          previous.includes(processorId)
            ? previous.filter((candidate) => candidate !== processorId)
            : [...previous, processorId],
        )
      }
      onSignInChange={(processorId, next) =>
        setLogins((previous) => ({ ...previous, [processorId]: next }))
      }
      onBrowse={onBrowse}
      onBack={() => setStep("harness")}
      onClose={onClose}
      onSubmit={() => (finishing ? finish() : setStep("sign-in"))}
    />
  )
}

function ExecutionChoice({
  label,
  description,
  offLabel,
  models,
  harnesses,
  detailOf,
  execution,
  pending,
  onChange,
}: {
  readonly label: string
  readonly description: string
  readonly offLabel: string | undefined
  readonly models: ReadonlyArray<AgentModel>
  readonly harnesses: ReadonlyArray<SettingsPickerGroup>
  readonly detailOf: (model: AgentModel) => string | undefined
  readonly execution: ExecutionSelectionTuple | undefined
  readonly pending: boolean
  readonly onChange: (execution: ExecutionSelectionTuple | undefined) => void
}) {
  const selected = models.find(
    (model) => choiceKey(model.processorId, model) === executionKey(execution),
  )
  return (
    <>
      <SettingsPicker
        label={label}
        description={description}
        groups={harnesses}
        options={[
          ...(offLabel === undefined ? [] : [{ value: OFF, label: offLabel }]),
          ...models.map((model) => {
            const option: Types.Mutable<SettingsPickerOption> = {
              value: choiceKey(model.processorId, model),
              label: model.label,
              groupId: model.processorId,
            }
            const detail = detailOf(model)
            if (detail !== undefined) option.detail = detail
            return option
          }),
        ]}
        value={
          execution === undefined
            ? offLabel === undefined
              ? undefined
              : OFF
            : executionKey(execution)
        }
        placeholder="Choose a model"
        unavailableLabel="Unavailable model"
        disabled={pending}
        onChange={(value) => {
          if (value === OFF) {
            onChange(undefined)
            return
          }
          const model = models.find(
            (candidate) =>
              choiceKey(candidate.processorId, candidate) === value,
          )
          if (model !== undefined) onChange(tupleFor(model, execution))
        }}
      />
      {execution !== undefined &&
      selected !== undefined &&
      selected.variants.length > 0 ? (
        <SettingsPicker
          label={`${label} thinking`}
          options={[
            { value: MODEL_DEFAULT, label: "Harness default" },
            ...selected.variants.map((variant) => ({
              value: variant,
              label: capitalized(variant),
            })),
          ]}
          value={
            execution.reasoning.kind === "set"
              ? execution.reasoning.value
              : MODEL_DEFAULT
          }
          disabled={pending}
          onChange={(value) =>
            onChange({
              ...execution,
              reasoning:
                value === MODEL_DEFAULT
                  ? { kind: "omit" }
                  : { kind: "set", value },
            })
          }
        />
      ) : null}
      {execution !== undefined &&
      selected !== undefined &&
      selected.speedTiers.length > 0 ? (
        <SettingsPicker
          label={`${label} speed`}
          options={[
            { value: STANDARD, label: "Standard" },
            ...selected.speedTiers.map((tier) => ({
              value: tier,
              label: capitalized(tier),
            })),
          ]}
          value={
            execution.speed.kind === "service_tier"
              ? execution.speed.serviceTierId
              : STANDARD
          }
          disabled={pending}
          onChange={(value) =>
            onChange({
              ...execution,
              speed:
                value === STANDARD
                  ? { kind: "standard" }
                  : { kind: "service_tier", serviceTierId: value },
            })
          }
        />
      ) : null}
    </>
  )
}

function AgentDetail({
  agentId,
  agent,
  agents,
  harnesses,
  providers,
  catalog,
  dictation,
  imageServices,
  settingUpPlugins,
  images,
  names,
  pending,
  failed,
  onBack,
  onSave,
  installing,
  onInstall,
  onRetryDownload,
  onAddHarness,
  onAddAccount,
  onDelete,
}: {
  readonly agentId: string
  readonly agent: AccountAgent
  readonly agents: AccountAgents
  readonly harnesses: ReadonlyArray<ProcessorSetupEntry>
  readonly providers: ReadonlyArray<Provider>
  readonly catalog: Catalog
  readonly dictation: DictationSelection | undefined
  readonly imageServices: ImageSelection | undefined
  readonly settingUpPlugins: ReadonlySet<string>
  readonly images: ReadonlyMap<string, string>
  readonly names: ReadonlyArray<string>
  readonly pending: boolean
  readonly failed: boolean
  readonly onBack: () => void
  readonly onSave: (agents: AccountAgents) => void
  readonly installing: boolean
  readonly onInstall: (pluginId: string) => void
  readonly onRetryDownload: (command: SetupProcessorsCommand) => void
  readonly onAddHarness: () => void
  readonly onAddAccount: (providerId: string) => void
  readonly onDelete: () => void
}) {
  const [name, setName] = useState(agent.name)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [chosenHarness, setChosenHarness] = useState<string>()
  const [removing, setRemoving] = useState<string>()
  const managed = useManagedPolicySummary() ?? undefined
  const update = (next: AccountAgent) => onSave({ ...agents, [agentId]: next })
  const harnessIds = agent.harnesses.map((harness) => harness.processorId)
  const allModels = catalogModels(catalog, harnessIds).filter(
    (model) => model.liveCall !== true && model.permissionOnly !== true,
  )
  const offered = offeredModels(agent, catalog)
  const approvalModels = agentApprovalModels(agent, catalog)
  const pickerHarnesses = harnesses.flatMap(
    (entry): ReadonlyArray<SettingsPickerGroup> => {
      if (entry.processorId === null) return []
      const harness: Types.Mutable<SettingsPickerGroup> = {
        id: entry.processorId,
        name: entry.displayName,
        monogram: monogramFor(entry.displayName, names),
      }
      const image = images.get(entry.pluginId)
      if (image !== undefined) harness.image = image
      return [harness]
    },
  )
  const voiceModels = agentVoiceModels(catalog)
  const voices = agentVoices(agent, catalog) ?? []
  const [defaultVoice] = voices
  const speakingVoice =
    voices.find((voice) => voice.voiceId === agent.speakingVoice) ??
    defaultVoice
  const removeHarness = (processorId: string) => {
    const remaining = agent.harnesses.filter(
      (harness) => harness.processorId !== processorId,
    )
    if (remaining.length === 0) return
    setRemoving(processorId)
    setChosenHarness(undefined)
    update({ ...agent, harnesses: remaining })
  }
  const setOffered = (keys: ReadonlyArray<string>, on: boolean) => {
    const current = new Set(offered.map((candidate) => candidate.modelKey))
    for (const key of keys)
      if (on) current.add(key)
      else current.delete(key)
    const models = allModels
      .filter((candidate) => current.has(candidate.modelKey))
      .map((candidate) => candidate.modelRouteRef)
    const connected = allModels.filter((candidate) => candidate.available)
    const followsConnected =
      connected.length === current.size &&
      connected.every((candidate) => current.has(candidate.modelKey))
    const { models: _models, ...rest } = agent
    update(followsConnected ? rest : { ...rest, models })
  }
  const selectedHarness =
    agent.harnesses.find((harness) => harness.processorId === chosenHarness) ??
    agent.harnesses[0]
  const selectedEntry = harnesses.find(
    (entry) => entry.processorId === selectedHarness?.processorId,
  )
  const selectedDownload =
    selectedEntry === undefined ? undefined : harnessDownload(selectedEntry)
  const offeredKeys = new Set(offered.map((model) => model.modelKey))
  const selectedModels = allModels
    .filter((model) => model.processorId === selectedHarness?.processorId)
    .toSorted((left, right) => Number(right.available) - Number(left.available))
  const providerOf = (model: AgentModel) => modelProvider(providers, model)
  const signInExpired = (model: AgentModel) => {
    const provider = providerOf(model)
    return (
      !model.available &&
      provider !== undefined &&
      (loginsFor(providers, provider.id).some(
        (login) => login.reconnectRequired,
      ) ||
        catalog.some(
          (processor) =>
            processor.processorId === model.processorId &&
            processor.unavailableRoutes?.some(
              (route) =>
                route.reason === "sign_in_expired" &&
                route.credentialProviderId === provider.id,
            ) === true,
        ))
    )
  }
  const declaredSignIns = signInProviders(selectedEntry)
  const modelProviders = [
    ...new Map(
      selectedModels.flatMap((model) => {
        const provider = providerOf(model)
        return provider === undefined ? [] : [[provider.id, provider] as const]
      }),
    ).values(),
  ]
  const isSignedIn = (providerId: string) =>
    loginsFor(providers, providerId).length > 0
  const compactSignIns = declaredSignIns.length > 3
  const signIns: ReadonlyArray<{
    readonly providerId: string
    readonly providerName: string
  }> =
    declaredSignIns.length > 0
      ? compactSignIns
        ? declaredSignIns.filter((connection) =>
            isSignedIn(connection.providerId),
          )
        : declaredSignIns
      : modelProviders
          .filter((provider) => isSignedIn(provider.id))
          .map((provider) => ({
            providerId: provider.id,
            providerName: provider.name,
          }))
  const signedIn = declaredSignIns.filter((connection) =>
    isSignedIn(connection.providerId),
  )
  const connectable = (
    declaredSignIns.length > 0
      ? compactSignIns
        ? declaredSignIns
            .filter((connection) => !isSignedIn(connection.providerId))
            .map((connection) => ({
              id: connection.providerId,
              name: connection.providerName,
            }))
        : []
      : modelProviders.filter((provider) => !isSignedIn(provider.id))
  ).toSorted((left, right) => left.name.localeCompare(right.name))
  const runsOn =
    selectedHarness === undefined
      ? undefined
      : usedFirst(declaredSignIns, selectedHarness).find(
          (connection) =>
            effectiveLogin(
              loginsFor(providers, connection.providerId),
              selectedHarness,
            ) !== undefined,
        )
  const harnessOptions = (selectedEntry?.options ?? []).map((option) => {
    const needed =
      option.signIn === undefined
        ? undefined
        : (declaredSignIns.find(
            (connection) => connection.providerId === option.signIn,
          )?.providerName ?? option.signIn)
    const unavailable =
      option.signIn === undefined || runsOn?.providerId === option.signIn
        ? undefined
        : runsOn === undefined
          ? `Needs this agent's ${needed} sign-in.`
          : `Needs ${needed}. This agent's ${selectedEntry?.displayName ?? "harness"} runs on ${runsOn.providerName}.`
    return {
      ...option,
      unavailable,
      on:
        unavailable === undefined &&
        harnessOptionOn(option, selectedHarness?.options),
    }
  })
  const dictationService =
    agent.dictation?.service === null
      ? undefined
      : agent.dictation?.service === undefined
        ? dictation?.services.find(
            (service) =>
              service.status === "available" && service.available !== false,
          )
        : dictation?.services.find(
            (service) =>
              service.dictationServiceId === agent.dictation?.service,
          )
  const defaultModelName = dictationService?.models?.find(
    (model) => model.modelId === dictationService.defaultModel,
  )?.displayName
  const setDictation = (change: {
    readonly service?: string | null | undefined
    readonly model?: string | undefined
  }) => {
    const next: Types.Mutable<NonNullable<AccountAgent["dictation"]>> = {}
    const service =
      "service" in change ? change.service : agent.dictation?.service
    const model = "model" in change ? change.model : agent.dictation?.model
    if (service !== undefined) next.service = service
    if (model !== undefined && model.length > 0) next.model = model
    const { dictation: _dictation, ...rest } = agent
    update(Object.keys(next).length === 0 ? rest : { ...rest, dictation: next })
  }
  const imageService =
    agent.images?.service === null
      ? undefined
      : agent.images?.service === undefined
        ? imageServices?.services.find((service) => service.available)
        : imageServices?.services.find(
            (service) => service.imageServiceId === agent.images?.service,
          )
  const defaultImageModelName = imageService?.models?.find(
    (model) => model.modelId === imageService.defaultModel,
  )?.displayName
  const setImages = (change: {
    readonly service?: string | null | undefined
    readonly model?: string | undefined
  }) => {
    const next: Types.Mutable<NonNullable<AccountAgent["images"]>> = {}
    const service = "service" in change ? change.service : agent.images?.service
    const model = "model" in change ? change.model : agent.images?.model
    if (service !== undefined) next.service = service
    if (model !== undefined && model.length > 0) next.model = model
    const { images: _images, ...rest } = agent
    update(Object.keys(next).length === 0 ? rest : { ...rest, images: next })
  }
  return (
    <SettingsPage
      title={agent.name}
      description="Its harnesses and the account each uses, the models it offers, its default, approval and voice models, its dictation and its images. Spaces that use it follow every change."
      back={
        <Button variant="ghost" onPress={onBack}>
          ← Agents
        </Button>
      }
    >
      {failed ? (
        <Text tone="critical">
          This agent could not be saved. Please try again.
        </Text>
      ) : null}
      <SettingsGroup label="Agent" variant="page">
        <TextInput
          presentation="settings-page"
          label="Name"
          value={name}
          disabled={pending}
          onValueChange={setName}
          onCommit={() => {
            const trimmed = name.trim()
            if (trimmed.length > 0 && trimmed !== agent.name)
              update({ ...agent, name: trimmed })
          }}
        />
      </SettingsGroup>
      <SettingsGroup label="Harnesses" variant="page" plain>
        <AgentHarnessPanes
          harnesses={agent.harnesses.map((harness) => {
            const entry = harnesses.find(
              (candidate) => candidate.processorId === harness.processorId,
            )
            const name = entry?.displayName ?? harness.processorId
            const login = usedFirst(signInProviders(entry), harness)
              .map((connection) => {
                const logins = loginsFor(providers, connection.providerId)
                const current = effectiveLogin(logins, harness)
                return current === undefined
                  ? undefined
                  : loginLine(connection.providerName, current, logins)
              })
              .find((label) => label !== undefined)
            const image =
              entry === undefined ? undefined : images.get(entry.pluginId)
            const view: Types.Mutable<AgentHarnessEntry> = {
              id: harness.processorId,
              name,
              monogram: monogramFor(name, names),
              status:
                entry === undefined ||
                (!entry.installed && entry.runnable.via !== "built_in")
                  ? "Not installed"
                  : signInProviders(entry).length === 0
                    ? (entry.runnable.summary ?? "Ready")
                    : (login ?? "Not signed in"),
            }
            if (image !== undefined) view.image = image
            const version = entry?.runnable.version
            if (version !== undefined && version !== null)
              view.version = version
            return view
          })}
          selectedId={selectedHarness?.processorId}
          onSelect={setChosenHarness}
          {...(agent.harnesses.length > 1 ? { onRemove: removeHarness } : {})}
          removingId={
            pending &&
            agent.harnesses.some((harness) => harness.processorId === removing)
              ? removing
              : undefined
          }
          footer={
            <Button
              size="settings"
              variant="native"
              disabled={pending}
              onPress={onAddHarness}
            >
              + Add harness
            </Button>
          }
        >
          {selectedHarness === undefined ? (
            <Text tone="subtle">
              Add a harness to choose how this agent signs in and which models
              it offers.
            </Text>
          ) : (
            <>
              {selectedEntry === undefined ||
              selectedEntry.installed ||
              selectedEntry.runnable.via === "built_in" ? null : (
                <SettingsGroup label="Install" variant="page">
                  <SettingsRow
                    variant="page"
                    title={`Install ${selectedEntry.displayName}`}
                    description="Its plugin isn't installed yet, so this agent can't list or use its models."
                    control={{
                      kind: "custom",
                      node: (
                        <Button
                          size="settings"
                          variant="native"
                          disabled={installing}
                          loading={installing}
                          loadingLabel="Installing"
                          onPress={() => onInstall(selectedEntry.pluginId)}
                        >
                          Install
                        </Button>
                      ),
                    }}
                  />
                </SettingsGroup>
              )}
              {signIns.length === 0 && connectable.length === 0 ? null : (
                <SettingsGroup label="Accounts" variant="page">
                  {signIns.map((connection) => {
                    const logins = loginsFor(providers, connection.providerId)
                    const current = effectiveLogin(logins, selectedHarness)
                    const page = pluginPageOf(providers, connection.providerId)
                    return (
                      <SettingsRow
                        key={connection.providerId}
                        variant="page"
                        title={connection.providerName}
                        description={
                          logins.length === 0
                            ? `No account yet. Add one on ${page}.`
                            : current?.reconnectRequired === true
                              ? "Needs signing in again"
                              : undefined
                        }
                        control={
                          logins.length === 0
                            ? {
                                kind: "custom",
                                node: (
                                  <Button
                                    size="settings"
                                    variant="native"
                                    disabled={pending}
                                    onPress={() =>
                                      onAddAccount(connection.providerId)
                                    }
                                  >
                                    Add an account
                                  </Button>
                                ),
                              }
                            : {
                                kind: "custom",
                                node: (
                                  <ChoiceInput
                                    presentation="glass-bare"
                                    label={`${connection.providerName} login`}
                                    value={current?.accountId ?? NO_LOGIN}
                                    disabled={pending}
                                    choices={[
                                      ...logins.map((login) => ({
                                        value: login.accountId,
                                        label: loginLabel(login, logins),
                                      })),
                                      {
                                        value: NEW_SIGN_IN,
                                        label: "Add another account…",
                                      },
                                      {
                                        value: NO_LOGIN,
                                        label: "No account",
                                      },
                                    ]}
                                    onValueChange={(value) => {
                                      const families = [
                                        ...new Set(
                                          logins.map(
                                            (login) => login.accountProviderId,
                                          ),
                                        ),
                                      ]
                                      const setFamilies = (
                                        source: AccountAgent,
                                        accountId: null | undefined,
                                      ): AccountAgent => ({
                                        ...source,
                                        harnesses: source.harnesses.map(
                                          (candidate) =>
                                            candidate.processorId ===
                                            selectedHarness.processorId
                                              ? families.reduce(
                                                  (harness, family) =>
                                                    withAccount(
                                                      harness,
                                                      family,
                                                      accountId,
                                                    ),
                                                  candidate,
                                                )
                                              : candidate,
                                        ),
                                      })
                                      if (value === NO_LOGIN) {
                                        update(setFamilies(agent, null))
                                        return
                                      }
                                      if (value === NEW_SIGN_IN) {
                                        onAddAccount(connection.providerId)
                                        return
                                      }
                                      const login = logins.find(
                                        (candidate) =>
                                          candidate.accountId === value,
                                      )
                                      if (login !== undefined)
                                        update({
                                          ...agent,
                                          harnesses: agent.harnesses.map(
                                            (candidate) =>
                                              candidate.processorId ===
                                              selectedHarness.processorId
                                                ? withAccount(
                                                    candidate,
                                                    login.accountProviderId,
                                                    login.accountId,
                                                  )
                                                : candidate,
                                          ),
                                        })
                                    }}
                                  />
                                ),
                              }
                        }
                      />
                    )
                  })}
                  {signedIn.length < 2 ? null : (
                    <SettingsPicker
                      label="Use"
                      description={`The sign-in ${selectedEntry?.displayName ?? "this harness"} runs on.`}
                      options={signedIn.map((connection) => ({
                        value: connection.providerId,
                        label: connection.providerName,
                      }))}
                      value={
                        signedIn.find(
                          (connection) =>
                            connection.providerId === selectedHarness.use,
                        )?.providerId ?? signedIn[0]?.providerId
                      }
                      disabled={pending}
                      onChange={(providerId) =>
                        update({
                          ...agent,
                          harnesses: agent.harnesses.map((candidate) =>
                            candidate.processorId ===
                            selectedHarness.processorId
                              ? { ...candidate, use: providerId }
                              : candidate,
                          ),
                        })
                      }
                    />
                  )}
                  {connectable.length === 0 ? null : (
                    <SettingsPicker
                      label="Add a provider"
                      description={`Opens the plugin page of another provider ${selectedEntry?.displayName ?? "this harness"} can use, where you add its account.`}
                      options={connectable.map((provider) => ({
                        value: provider.id,
                        label: provider.name,
                      }))}
                      value={undefined}
                      placeholder="Choose a provider"
                      disabled={pending}
                      onChange={onAddAccount}
                    />
                  )}
                </SettingsGroup>
              )}
              {harnessOptions.length === 0 ? null : (
                <SettingsGroup label="Options" variant="page">
                  {harnessOptions.map((option) => (
                    <ManagedControl
                      key={option.id}
                      reason={managedSummaryDenial(
                        managed,
                        managed?.limits.lockedHarnesses?.includes(
                          selectedHarness.processorId,
                        ) === true,
                        "changing how this harness runs",
                      )}
                    >
                      <SettingsRow
                        key={option.id}
                        variant="page"
                        title={option.label}
                        description={option.unavailable ?? option.description}
                        control={{
                          kind: "switch",
                          checked: option.on,
                          disabled: pending || option.unavailable !== undefined,
                          onChange: (on) =>
                            update({
                              ...agent,
                              harnesses: agent.harnesses.map((candidate) =>
                                candidate.processorId ===
                                selectedHarness.processorId
                                  ? withOption(candidate, option.id, on)
                                  : candidate,
                              ),
                            }),
                        }}
                      />
                    </ManagedControl>
                  ))}
                </SettingsGroup>
              )}
              <SettingsGroup
                label={`${selectedEntry?.displayName ?? "Harness"} models`}
                variant="page"
                plain
                grow
              >
                {selectedDownload === undefined ? (
                  <AgentModelList
                    models={selectedModels.map((model) => ({
                      key: model.modelKey,
                      name: model.label,
                      id: model.modelRouteRef.routeId,
                      connectable:
                        signInExpired(model) ||
                        (!model.available &&
                          providerOf(model) !== undefined &&
                          loginsFor(providers, providerOf(model)?.id ?? "")
                            .length === 0),
                      ...(signInExpired(model)
                        ? { connectLabel: "Sign in again" }
                        : {}),
                      capabilities: [
                        model.available
                          ? undefined
                          : signInExpired(model)
                            ? "Sign-in expired"
                            : "Not connected",
                        model.speedTiers.length > 0 ? "Fast mode" : undefined,
                        model.variants.length > 0 ? "Reasoning" : undefined,
                      ]
                        .filter((part) => part !== undefined)
                        .join(" · "),
                      enabled: offeredKeys.has(model.modelKey),
                    }))}
                    pending={pending}
                    emptyMessage="Choose this agent for your Main Space to list this harness's models here."
                    onConnect={(key) => {
                      const model = selectedModels.find(
                        (candidate) => candidate.modelKey === key,
                      )
                      const provider =
                        model === undefined ? undefined : providerOf(model)
                      if (provider !== undefined) onAddAccount(provider.id)
                    }}
                    onToggle={(key, on) => setOffered([key], on)}
                    onToggleAll={(on) =>
                      setOffered(
                        selectedModels.map((model) => model.modelKey),
                        on,
                      )
                    }
                  />
                ) : (
                  <SettingsRow
                    variant="page"
                    title={
                      selectedDownload.failure === null
                        ? `Downloading ${selectedDownload.name}…`
                        : `${selectedDownload.name} could not be downloaded`
                    }
                    description={
                      selectedDownload.failure ?? selectedDownload.detail
                    }
                    control={{
                      kind: "custom",
                      node:
                        selectedDownload.failure === null ? (
                          <ProgressBar
                            value={selectedDownload.percent}
                            label={`Downloading ${selectedDownload.name}`}
                          />
                        ) : (
                          <Button
                            size="settings"
                            variant="native"
                            disabled={installing}
                            loading={installing}
                            onPress={() =>
                              onRetryDownload(selectedDownload.retry)
                            }
                          >
                            Retry
                          </Button>
                        ),
                    }}
                  />
                )}
              </SettingsGroup>
            </>
          )}
        </AgentHarnessPanes>
      </SettingsGroup>
      <SettingsGroup label="Models" variant="page">
        <ManagedControl
          reason={managedPathDenial(
            managed,
            `settings.json:agents.${agentId}.default`,
          )}
        >
          <ExecutionChoice
            label="Default model"
            description="The model a Space using this agent answers with, unless a Task names another."
            offLabel={undefined}
            models={offered}
            harnesses={pickerHarnesses}
            detailOf={(model) => providerOf(model)?.name}
            execution={agent.default}
            pending={pending}
            onChange={(execution) =>
              update(withRole(agent, "default", execution))
            }
          />
        </ManagedControl>
        <ManagedControl
          reason={managedPathDenial(
            managed,
            `settings.json:agents.${agentId}.permission`,
          )}
        >
          <ExecutionChoice
            label="Auto-approval model"
            description="Answers approval requests for you. Each place's own permission rules still apply."
            offLabel="Off"
            models={approvalModels}
            harnesses={pickerHarnesses}
            detailOf={(model) => providerOf(model)?.name}
            execution={agent.permission}
            pending={pending}
            onChange={(execution) =>
              update(withRole(agent, "permission", execution))
            }
          />
        </ManagedControl>
        <ManagedControl
          reason={managedPathDenial(
            managed,
            `settings.json:agents.${agentId}.voice`,
          )}
        >
          <ExecutionChoice
            label="Voice model"
            description="Holds voice calls in Spaces that use this agent. Off turns voice calls off."
            offLabel="Off"
            models={voiceModels}
            harnesses={pickerHarnesses}
            detailOf={(model) => providerOf(model)?.name}
            execution={agent.voice}
            pending={pending}
            onChange={(execution) =>
              update(withVoiceModel(agent, execution, catalog))
            }
          />
        </ManagedControl>
        {voices.length < 2 || speakingVoice === undefined ? null : (
          <ManagedControl
            reason={managedPathDenial(
              managed,
              `settings.json:agents.${agentId}.speakingVoice`,
            )}
          >
            <SettingsPicker
              label="Voice"
              description="The voice this agent speaks in on calls. A call already going keeps the voice it started with."
              options={voices.map((voice) => ({
                value: voice.voiceId,
                label:
                  voice === defaultVoice
                    ? `${voice.label} (default)`
                    : voice.label,
                ...(voice.description === undefined
                  ? {}
                  : { detail: voice.description }),
              }))}
              value={speakingVoice.voiceId}
              disabled={pending}
              onChange={(voiceId) =>
                update({ ...agent, speakingVoice: voiceId })
              }
            />
          </ManagedControl>
        )}
      </SettingsGroup>
      <SettingsGroup label="Dictation" variant="page">
        <SettingsPicker
          label="Dictation service"
          description="Turns speech into text in Spaces that use this agent. Each Space keeps its own names and jargon."
          options={dictationChoices(
            dictation,
            agent.dictation?.service,
            settingUpPlugins,
          )}
          value={
            agent.dictation?.service === undefined
              ? (dictationService?.dictationServiceId ?? NO_DICTATION)
              : agent.dictation.service === null
                ? NO_DICTATION
                : agent.dictation.service
          }
          disabled={pending}
          onChange={(value) =>
            setDictation({
              service: value === NO_DICTATION ? null : value,
              model: undefined,
            })
          }
        />
        {dictationService?.models === undefined ||
        dictationService.models.length < 2 ? null : (
          <SettingsPicker
            label="Transcription model"
            description="The model the dictation service transcribes with."
            options={[
              {
                value: SERVICE_DEFAULT,
                label: `Service default${defaultModelName === undefined ? "" : ` (${defaultModelName})`}`,
              },
              ...dictationService.models.map((model) => ({
                value: model.modelId,
                label: model.displayName,
              })),
            ]}
            value={agent.dictation?.model ?? SERVICE_DEFAULT}
            disabled={pending}
            onChange={(value) =>
              setDictation({
                model: value === SERVICE_DEFAULT ? undefined : value,
              })
            }
          />
        )}
      </SettingsGroup>
      <SettingsGroup label="Images" variant="page">
        <SettingsPicker
          label="Image service"
          description="Makes and edits images for Tasks in Spaces that use this agent, when their harness has no image tool of its own."
          options={imageServiceChoices(imageServices, agent.images?.service)}
          value={
            agent.images?.service === undefined
              ? (imageService?.imageServiceId ?? NO_DICTATION)
              : agent.images.service === null
                ? NO_DICTATION
                : agent.images.service
          }
          disabled={pending}
          onChange={(value) =>
            setImages({
              service: value === NO_DICTATION ? null : value,
              model: undefined,
            })
          }
        />
        {imageService?.models === undefined ||
        imageService.models.length < 2 ? null : (
          <SettingsPicker
            label="Image model"
            description="The model the image service makes images with."
            options={[
              {
                value: SERVICE_DEFAULT,
                label: `Service default${defaultImageModelName === undefined ? "" : ` (${defaultImageModelName})`}`,
              },
              ...imageService.models.map((model) => ({
                value: model.modelId,
                label: model.displayName,
              })),
            ]}
            value={agent.images?.model ?? SERVICE_DEFAULT}
            disabled={pending}
            onChange={(value) =>
              setImages({
                model: value === SERVICE_DEFAULT ? undefined : value,
              })
            }
          />
        )}
      </SettingsGroup>
      <SettingsGroup label="Delete" variant="page">
        {confirmDelete ? (
          <Stack direction="row" justify="end" wrap>
            <Button
              size="settings"
              variant="native"
              disabled={pending}
              onPress={() => setConfirmDelete(false)}
            >
              Cancel
            </Button>
            <Button
              size="settings"
              variant="native"
              disabled={pending}
              onPress={onDelete}
            >
              Delete {agent.name}
            </Button>
          </Stack>
        ) : (
          <SettingsRow
            variant="page"
            title="Delete agent"
            description="Spaces that use it keep their current settings until you choose another agent for them. Its logins stay signed in."
            control={{
              kind: "custom",
              node: (
                <Button
                  size="settings"
                  variant="native"
                  disabled={pending}
                  onPress={() => setConfirmDelete(true)}
                >
                  Delete
                </Button>
              ),
            }}
          />
        )}
      </SettingsGroup>
    </SettingsPage>
  )
}
