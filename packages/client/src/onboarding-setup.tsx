import type { OnboardingContinuation } from "#onboarding-continuation"
import { OnboardingAccount } from "#onboarding-account"
import type { OnboardingAccountHistory } from "#onboarding-host"
import type { SpaceExecutionSetup } from "@outer/gate/contracts/space-messages"
import type { ProcessorSetupEntry } from "@outer/gate/contracts/processor-setup"
import { useAction, useResource } from "@outer/constellation/react-dom"
import { OuterDictationResource } from "#dictation-data"
import { OuterSignupPolicyResource } from "#signup-policy-data"
import { Effect, Schema, type Types } from "effect"
import { useState, type ReactNode } from "react"
import ottoAvatar from "@outer/client/otto-avatar.png"
import type {
  ExecutionSelectionTuple,
  SpaceExecutionDefaults,
} from "@outer/gate/contracts/execution-selection"
import {
  Button,
  Markdown,
  Message,
  MessageConfirmation,
  MessageForm,
  OnboardingAccentStep,
  OnboardingAgentsStep,
  OnboardingAccountConnectionsStep,
  OnboardingBotStep,
  OnboardingModelStep,
  OnboardingNameStep,
  Text,
  type ModelPickerOption,
} from "@outer/ui-react"
import { OnboardingLayout } from "#onboarding-layout"
import { OUTER_IDENTITY_PALETTE } from "#internal/identity-palette"
import {
  ComputersPairingAction,
  OuterComputersResource,
} from "#internal/computers"
import type { ComputerOuterApart } from "#internal/computers-contract"
import {
  computerOuterApartActionOf,
  computerOuterApartSentence,
} from "#internal/computer-outer-apart"
import {
  OuterSetupMainResource,
  SetupProcessorsAction,
  SetupConversationCompleteAction,
} from "#internal/setup"
import type { SetupProcessorsSnapshot } from "#internal/setup-contract"
import { harnessDownload, useAgentRuntimeControls } from "#setup"
import {
  useProviderConnections,
  ProviderConnectionFields,
} from "#provider-connections"
import { readSpaceAvatar } from "#space-message-actions"
import { onboardingModelReasoning } from "#internal/onboarding-model-reasoning"
import { SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION } from "@outer/gate/contracts/execution-selection"

type Step =
  | "name"
  | "accent"
  | "agents"
  | "connections"
  | "bot"
  | "model"
  | "create"
const steps: ReadonlyArray<Step> = [
  "name",
  "accent",
  "bot",
  "agents",
  "connections",
  "model",
  "create",
]
const DisplayName = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(80),
)
const BotAvatar = Schema.Struct({
  type: Schema.Literals(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  size: Schema.Number.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(5 * 1024 * 1024),
  ),
})

const onboardingServices = {
  useRuntimes: useAgentRuntimeControls,
  useAccountImport: () => useAction(SetupProcessorsAction),
  useMain: (refreshKey: string | undefined) =>
    useResource(
      OuterSetupMainResource,
      refreshKey === undefined
        ? { version: 1, identityOnly: true }
        : { version: 1, refreshKey },
    ),
  useCompletion: () => useAction(SetupConversationCompleteAction),
  useConnections: useProviderConnections,
  useSignupPolicy: () => useResource(OuterSignupPolicyResource, { version: 1 }),
}

function OnboardingAccountElsewhere({
  from,
  apart,
  updating,
  updateError,
  onUpdate,
}: {
  readonly from: string | undefined
  readonly apart: ComputerOuterApart | undefined
  readonly updating: boolean
  readonly updateError: string | undefined
  readonly onUpdate: (computerId: string) => void
}) {
  const where = from ?? "your other computer"
  const updateComputerId = apart?.updateComputerId
  const checkAgain = (
    <MessageConfirmation
      confirmLabel="Check again"
      onConfirm={() => window.location.reload()}
    />
  )
  if (apart === undefined)
    return (
      <>
        <Text>{`Your account hasn’t arrived from ${where} yet.`}</Text>
        {checkAgain}
      </>
    )
  return (
    <>
      <Text>{`Your account is on ${where}, and it can’t come to this computer yet.`}</Text>
      <Text>
        {computerOuterApartSentence({ state: apart.state, name: where })}
      </Text>
      {updateError ? <Text tone="critical">{updateError}</Text> : null}
      {updateComputerId !== undefined ? (
        <MessageConfirmation
          confirmLabel={computerOuterApartActionOf(apart.state)}
          loading={updating}
          onConfirm={() => onUpdate(updateComputerId)}
        />
      ) : apart.state === "updating" || apart.state === "unanswered" ? (
        checkAgain
      ) : null}
    </>
  )
}

export function OnboardingAccountArriving({
  accountHistory,
  continuation,
}: {
  readonly continuation?: OnboardingContinuation
  readonly accountHistory?: OnboardingAccountHistory
}) {
  const computers = useResource(OuterComputersResource, { version: 1 })
  const pairing = useAction(ComputersPairingAction)
  const knownComputers =
    computers.status === "ready" || computers.status === "refreshing"
      ? computers.value.computers
      : []
  const apartComputer = knownComputers.find(
    (computer) => computer.outerApart !== undefined,
  )
  const accountComputer =
    apartComputer ??
    knownComputers.find((computer) => computer.status === "paired")
  const updateTarget = knownComputers.find(
    (computer) => computer.id === apartComputer?.outerApart?.updateComputerId,
  )
  return (
    <OnboardingLayout step={0} continuation={continuation}>
      {accountHistory && !continuation ? (
        <OnboardingAccount history={accountHistory} />
      ) : null}
      <Message
        messageId="onboarding-account-elsewhere"
        sender="Otto"
        timestamp="Just now"
        spacing={8}
      >
        <OnboardingAccountElsewhere
          from={accountComputer?.name}
          apart={apartComputer?.outerApart}
          updating={
            pairing.state.active.length > 0 || pairing.state.queued.length > 0
          }
          updateError={
            pairing.state.latest._tag === "expected-failure"
              ? pairing.state.latest.presentation.label
              : updateTarget?.update?.status === "failed"
                ? updateTarget.update.detail
                : undefined
          }
          onUpdate={(computerId) =>
            pairing.execute({
              version: 1,
              command: { _tag: "update-outer", computerId },
            })
          }
        />
      </Message>
    </OnboardingLayout>
  )
}

export type OnboardingServices = typeof onboardingServices

export const OuterOnboardingSetup = createOnboardingSetup(onboardingServices)

export function createOnboardingSetup(services: OnboardingServices) {
  return function OnboardingSetup({
    accountHistory,
    continuation,
  }: {
    readonly continuation?: OnboardingContinuation
    readonly accountHistory?: OnboardingAccountHistory
  }) {
    const runtimes = services.useRuntimes()
    const accountImportAction = services.useAccountImport()
    const accountImportLatest = accountImportAction.state.latest
    const accountImportExecutionId =
      "executionId" in accountImportLatest
        ? accountImportLatest.executionId
        : null
    const [importing, setImporting] = useState<{
      readonly id: string
      readonly previousExecutionId: typeof accountImportExecutionId
    }>()
    const [importResults, setImportResults] = useState<
      Readonly<Record<string, NonNullable<SetupProcessorsSnapshot["imported"]>>>
    >({})
    if (
      importing &&
      accountImportExecutionId !== importing.previousExecutionId &&
      accountImportAction.state.active.length === 0 &&
      accountImportAction.state.queued.length === 0
    ) {
      if (
        accountImportLatest._tag === "succeeded" &&
        accountImportLatest.value.imported
      )
        setImportResults({
          ...importResults,
          [importing.id]: accountImportLatest.value.imported,
        })
      setImporting(undefined)
    }
    const providers = services.useConnections(
      JSON.stringify([
        importResults,
        runtimes.snapshot?.plugins?.catalog.installed,
        runtimes.snapshot?.status.processors.flatMap(
          (entry) => entry.signIn.connectedProviderIds,
        ),
      ]),
    )
    const completion = services.useCompletion()
    const signupPolicy = services.useSignupPolicy()
    const policyLoading = signupPolicy.status === "pending"
    const member =
      (signupPolicy.status === "ready" ||
        signupPolicy.status === "refreshing") &&
      signupPolicy.value.access === "not-admin"
    const [step, setStep] = useState<Step>("name")
    const [personName, setPersonName] = useState("")
    const [personNameError, setPersonNameError] = useState<string>()
    const [accent, setAccent] = useState("sky")
    const [selectedAgents, setSelectedAgents] =
      useState<ReadonlyArray<string>>()
    const [installRequested, setInstallRequested] = useState(false)
    const [installedSelection, setInstalledSelection] =
      useState<ReadonlyArray<string>>()
    const [connecting, setConnecting] = useState<{
      id: string
      revision: number
    }>()
    const [botName, setBotName] = useState("Otto")
    const [botAvatar, setBotAvatar] = useState(ottoAvatar)
    const [nameError, setNameError] = useState<string>()
    const [avatarError, setAvatarError] = useState<string>()
    const [choiceId, setChoiceId] = useState<string>()
    const [voiceId, setVoiceId] = useState<string | null>()
    const [permissionId, setPermissionId] = useState<string>()
    const [dictationId, setDictationId] = useState<string>()
    const dictation = useResource(OuterDictationResource, {
      version: 1,
      refreshKey: JSON.stringify([
        step === "model",
        runtimes.snapshot?.plugins?.catalog.installed,
        runtimes.snapshot?.status.processors.flatMap(
          (entry) => entry.signIn.connectedProviderIds,
        ),
      ]),
    })
    const dictationServices = (
      dictation.status === "ready" || dictation.status === "refreshing"
        ? dictation.value.services
        : []
    ).filter(
      (service) =>
        service.status === "available" && service.available !== false,
    )
    const selectedDictation =
      dictationId ?? dictationServices[0]?.dictationServiceId ?? "none"
    const [reasoning, setReasoning] = useState<string>()
    const [permissionReasoning, setPermissionReasoning] = useState<string>()
    const [defaults, setDefaults] = useState<SpaceExecutionDefaults>()
    const [readingAvatar, setReadingAvatar] = useState(false)
    const [createError, setCreateError] = useState<string>()
    const [modelLoads, setModelLoads] = useState(0)
    const completionPending =
      completion.state.active.length > 0 || completion.state.queued.length > 0
    const completionError =
      completion.state.latest._tag === "expected-failure"
        ? completion.state.latest.presentation.label
        : undefined
    const snapshot = runtimes.snapshot
    const plugins = snapshot?.plugins
    const catalog =
      plugins?.catalog.sections.flatMap((section) => section.plugins) ?? []
    const entries = snapshot?.status.processors ?? []
    const agentCatalog = catalog.flatMap((plugin) => {
      const entry = entries.find((entry) => entry.pluginId === plugin.id)
      const offered =
        !member || plugins?.catalog.installed.includes(plugin.id) === true
      return plugin.categories.includes("agents") && entry && offered
        ? [{ ...plugin, name: entry.displayName }]
        : []
    })
    const marketplaces = (plugins?.marketplaces ?? []).filter(
      (marketplace) => !marketplace.personal,
    )
    const unreachedMarketplace = marketplaces.find(
      (marketplace) => marketplace.reachable === false,
    )
    const refreshMarketplaces = () =>
      runtimes.onCommand({ kind: "refresh_marketplaces" })
    const agentsEmptyMessage = member
      ? "No agents are installed on this Outer yet. Ask an admin of this Outer to install one."
      : runtimes.pending
        ? "Looking for agents in the plugin marketplace…"
        : unreachedMarketplace
          ? `Agents are downloaded from the plugin marketplace, and Outer could not read it at ${unreachedMarketplace.address}: ${unreachedMarketplace.error ?? "it did not answer."}`
          : marketplaces.length > 0
            ? "The plugin marketplace has no agents for this version of Outer. You can add agents later in Settings."
            : undefined
    const detected = entries
      .filter(
        (entry) =>
          entry.onThisComputer?.installed === true ||
          entry.onThisComputer?.signedIn === true ||
          (entry.runnable.state === "ready" && entry.runnable.via === "local"),
      )
      .map((entry) => entry.pluginId)
    const agentIds =
      selectedAgents ??
      agentCatalog
        .filter(
          (plugin) =>
            detected.includes(plugin.id) ||
            plugins?.selected.includes(plugin.id) ||
            plugins?.catalog.installed.includes(plugin.id),
        )
        .map((plugin) => plugin.id)
    const pluginIds = agentIds
    const selectedEntries = entries.filter((entry) =>
      agentIds.includes(entry.pluginId),
    )
    const readyAgents = selectedEntries
      .filter((entry) => entry.runnable.state === "ready")
      .map((entry) => entry.pluginId)
      .join(",")
    const models = services.useMain(
      modelLoads === 0
        ? undefined
        : `onboarding-models:${modelLoads}:${readyAgents}`,
    )
    const modelsLoaded =
      models.status === "ready" || models.status === "refreshing"
    const mainPending =
      modelLoads > 0 && !modelsLoaded && models.status !== "failed"
    const main = modelLoads > 0 && modelsLoaded ? models.value : undefined
    const mainError =
      modelLoads > 0 && models.status === "failed"
        ? "Models could not be loaded. Go back and confirm your accounts to try again."
        : undefined
    const failedDownloads =
      plugins?.failures?.filter((failure) =>
        pluginIds.includes(failure.pluginId),
      ) ?? []
    const downloadsRunning =
      plugins?.downloading.some((id) => pluginIds.includes(id)) === true
    const harnessDownloads = selectedEntries.flatMap((entry) => {
      const download = harnessDownload(entry)
      return download === undefined ? [] : [download]
    })
    const harnessesSettling = selectedEntries.some(
      (entry) =>
        entry.runnable.state === "acquiring" ||
        entry.runnable.state === "unchecked",
    )
    const installationComplete =
      installRequested &&
      !harnessesSettling &&
      harnessDownloads.length === 0 &&
      runtimes.installationOutcome === "installed" &&
      !runtimes.pending &&
      !runtimes.error &&
      failedDownloads.length === 0 &&
      plugins !== undefined &&
      !downloadsRunning &&
      pluginIds.every((id) => plugins.catalog.installed.includes(id))
    if (installationComplete) {
      setInstallRequested(false)
      setInstalledSelection(pluginIds)
      setStep("connections")
    }
    const installationPending =
      step === "agents" &&
      (runtimes.pending ||
        downloadsRunning ||
        (installRequested &&
          runtimes.installationOutcome !== "failed" &&
          !runtimes.error &&
          failedDownloads.length === 0))
    const position = steps.indexOf(step)
    const name = botName.trim() || "Otto"
    const accentColor = OUTER_IDENTITY_PALETTE.find(
      (color) => color.id === accent,
    )?.value
    const selectedProcessorIds = new Set(
      entries
        .filter((entry) => agentIds.includes(entry.pluginId))
        .flatMap((entry) => (entry.processorId ? [entry.processorId] : [])),
    )
    const liveEntries =
      main?.catalog?.entries.filter((entry) => entry.liveCall) ?? []
    const isVoice = (processorId: string) =>
      liveEntries.some((entry) => entry.execution.processorId === processorId)
    const catalogChoice = (choice: SpaceExecutionSetup["choices"][number]) =>
      choice.available && choice.modelRouteRef && !isVoice(choice.processorId)
    const choices = (main?.execution?.choices ?? []).filter(
      (choice) =>
        catalogChoice(choice) && selectedProcessorIds.has(choice.processorId),
    )
    const permissionChoices = (
      main?.execution?.permissionChoices ??
      main?.execution?.choices ??
      []
    ).filter(catalogChoice)
    const taskChoiceIds = new Set(
      main?.execution?.choices.map((choice) => choice.choiceId),
    )
    const selectedPermission =
      permissionId ??
      permissionChoices.find((choice) => !taskChoiceIds.has(choice.choiceId))
        ?.choiceId ??
      choiceId
    const providerName = (providerId: string | null | undefined) =>
      main?.execution?.providers.find((provider) => provider.id === providerId)
        ?.name ??
      providers.snapshot?.providers.find(
        (provider) => provider.id === providerId,
      )?.name ??
      providerId ??
      undefined
    const expiredRoute = main?.execution?.processors
      .filter((processor) => selectedProcessorIds.has(processor.processorId))
      .flatMap((processor) => processor.unavailableRoutes ?? [])
      .find((route) => route.reason === "sign_in_expired")
    const defaultReasoning = onboardingModelReasoning(
      choices.find((choice) => choice.choiceId === choiceId)?.variants,
      reasoning,
    )
    const reviewReasoning = onboardingModelReasoning(
      permissionChoices.find((choice) => choice.choiceId === selectedPermission)
        ?.variants,
      permissionReasoning,
    )
    const processorOf = (processorId: string) =>
      main?.execution?.processors.find(
        (processor) => processor.processorId === processorId,
      )
    const modelOption = (choice: SpaceExecutionSetup["choices"][number]) => {
      const processor = processorOf(choice.processorId)
      const option: Types.Mutable<ModelPickerOption> = {
        id: choice.choiceId,
        label: choice.label,
        available: choice.available,
        variants: choice.variants,
        provider: providerName(
          choice.credentialProviderId ?? choice.providerId,
        ),
        agent: processor?.label ?? choice.processorId,
      }
      if (processor?.image !== undefined) option.agentImage = processor.image
      return option
    }
    const voiceOptions = [
      ...new Map(
        liveEntries
          .filter((entry) => entry.eligible)
          .map((entry) => {
            const execution = entry.execution
            const id = `${execution.processorId}:${execution.modelRouteRef.accessProviderId}:${execution.modelRouteRef.routeId}`
            const choice = main?.execution?.choices.find(
              (choice) =>
                choice.processorId === execution.processorId &&
                choice.modelRouteRef?.accessProviderId ===
                  execution.modelRouteRef.accessProviderId &&
                choice.modelRouteRef?.routeId ===
                  execution.modelRouteRef.routeId,
            )
            const processor = processorOf(execution.processorId)
            const option: Types.Mutable<
              ModelPickerOption & { readonly execution: typeof execution }
            > = {
              id,
              label: choice?.label ?? entry.modelId,
              available: entry.eligible,
              provider: providerName(
                choice?.credentialProviderId ?? choice?.providerId,
              ),
              agent: processor?.label ?? execution.processorId,
              execution,
            }
            if (processor?.image !== undefined)
              option.agentImage = processor.image
            return [id, option] as const
          }),
      ).values(),
    ]
    const selectedVoice =
      voiceId === undefined
        ? (voiceOptions.find((option) => option.available)?.id ?? null)
        : voiceOptions.some((option) => option.id === voiceId)
          ? voiceId
          : null
    const accounts = providers.snapshot?.providers ?? []
    const [knownImports, setKnownImports] = useState<{
      readonly snapshot?: SetupProcessorsSnapshot
      readonly entries: ReadonlyArray<
        ProcessorSetupEntry & { readonly image?: string }
      >
    }>({ entries: [] })
    if (snapshot && snapshot !== knownImports.snapshot)
      setKnownImports({
        snapshot,
        entries: [
          ...new Map(
            [
              ...knownImports.entries,
              ...entries
                .filter((entry) => entry.signIn.accountImport)
                .map((entry) => ({
                  ...entry,
                  image:
                    catalog.find((plugin) => plugin.id === entry.pluginId)
                      ?.image ??
                    knownImports.entries.find(
                      (known) => known.pluginId === entry.pluginId,
                    )?.image,
                })),
            ].map((entry) => [entry.pluginId, entry]),
          ).values(),
        ],
      })
    const importable = knownImports.entries.filter(
      (entry) =>
        entry.signIn.accountImport?.providerIds.some((providerId) => {
          const provider = accounts.find((account) => account.id === providerId)
          return (
            !provider ||
            provider.methods.some((method) => method.type !== "token")
          )
        }) &&
        pluginIds.includes(entry.pluginId) &&
        (installedSelection ?? plugins?.catalog.installed ?? []).includes(
          entry.pluginId,
        ),
    )
    const connectedAccountIds = new Set(
      accounts.flatMap((provider) => {
        const connected =
          provider.accounts
            ?.filter((account) => account.connected)
            .map((account) => account.connectionId) ?? []
        return connected.length > 0
          ? connected
          : provider.connected
            ? [provider.id]
            : []
      }),
    )
    const connectionOptions = [
      ...importable.map((entry) => {
        const result = importResults[`import:${entry.pluginId}`]
        const importedCount = new Set([
          ...(result?.importedProviderIds ?? []),
          ...(result?.skipped
            .filter((entry) => entry.reason === "already_connected")
            .map((entry) => entry.providerId) ?? []),
        ]).size
        const unavailableCount =
          result?.skipped.filter(
            (entry) => entry.reason !== "already_connected",
          ).length ?? 0
        return {
          id: `import:${entry.pluginId}`,
          name: entry.displayName,
          monogram: entry.displayName.slice(0, 2),
          image: entry.image,
          canImport: true,
          imported:
            entry.signIn.accountImport?.imported === true || importedCount > 0,
          status: [
            importedCount > 0
              ? `${importedCount} ${importedCount === 1 ? "account" : "accounts"} imported`
              : null,
            unavailableCount > 0
              ? `${unavailableCount} ${unavailableCount === 1 ? "account" : "accounts"} unavailable`
              : null,
          ]
            .filter(Boolean)
            .join(" · "),
          connected: false,
          methods: [],
        }
      }),
      ...accounts.map((provider) => ({
        id: provider.id,
        name: provider.name,
        monogram: provider.name.slice(0, 2),
        sourcePlugin: provider.sourcePlugin,
        image: catalog.find((plugin) => plugin.id === provider.sourcePlugin?.id)
          ?.image,
        canImport: false,
        imported: false,
        connected: provider.connected,
        methods: provider.methods.map((method) => ({
          providerId: provider.id,
          label: method.label,
          instructions: method.instructions ?? null,
        })),
      })),
    ]
    const provider = accounts.find((provider) => provider.id === connecting?.id)
    const message = (id: string, children: ReactNode) => (
      <Message
        key={id}
        messageId={`onboarding-${id}`}
        sender={name}
        timestamp="Just now"
        spacing={8}
      >
        {children}
      </Message>
    )
    const loadModels = () => {
      setModelLoads(modelLoads + 1)
      setDefaults(undefined)
    }
    const downloads = harnessDownloads.map((download) => ({
      id: download.pluginId,
      name: download.name,
      percent: download.percent,
      detail: download.detail,
      failure: download.failure,
      retrying: runtimes.pending,
      onRetry: () => runtimes.onCommand(download.retry),
    }))
    const create = () => {
      if (completionPending || readingAvatar) return
      setReadingAvatar(true)
      setCreateError(undefined)
      Effect.runFork(
        Effect.gen(function* () {
          const avatar = yield* Effect.tryPromise({
            try: async () => {
              const response = await fetch(botAvatar)
              if (!response.ok) throw new Error("avatar unavailable")
              const blob = await response.blob()
              return new File([blob], "avatar", { type: blob.type })
            },
            catch: () =>
              "The avatar could not be loaded. Try choosing another image.",
          }).pipe(Effect.flatMap(readSpaceAvatar))
          completion.execute({
            personName: personName.trim(),
            patch: {
              displayName: name,
              spaceAvatar: avatar,
              spaceColor: accent,
            },
            dictationServiceId:
              selectedDictation === "none" ? null : selectedDictation,
            ...(defaults
              ? { defaults }
              : selectedProcessorIds.size === 0
                ? {}
                : {
                    defaults: {
                      schemaVersion: SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
                      processorSelection: {
                        mode: "selected",
                        processorIds: [...selectedProcessorIds],
                      },
                    },
                  }),
          })
        }).pipe(
          Effect.catch((error) => Effect.sync(() => setCreateError(error))),
          Effect.ensuring(Effect.sync(() => setReadingAvatar(false))),
        ),
      )
    }
    return (
      <OnboardingLayout
        continuation={continuation}
        step={position}
        name={name}
        avatar={botAvatar}
        accent={accentColor}
      >
        {accountHistory && !continuation ? (
          <OnboardingAccount history={accountHistory} />
        ) : null}
        {message(
          "connected",
          <Markdown source="Your account is connected. Let’s make yourself at home." />,
        )}
        {runtimes.loadFailed
          ? message(
              "load-error",
              <>
                <Text tone="critical">Setup could not be loaded.</Text>
                <Button
                  loading={runtimes.pending}
                  onPress={() => runtimes.onCommand({ kind: "processors" })}
                >
                  Try again
                </Button>
              </>,
            )
          : null}
        {position >= steps.indexOf("name")
          ? message(
              "name",
              <OnboardingNameStep
                name={personName}
                nameError={personNameError}
                confirmed={step !== "name"}
                onNameChange={(value) => {
                  setPersonName(value)
                  setPersonNameError(undefined)
                }}
                onConfirm={() => {
                  if (!Schema.is(DisplayName)(personName.trim())) {
                    setPersonNameError("Enter a name of up to 80 characters.")
                    return
                  }
                  setStep("accent")
                }}
              />,
            )
          : null}
        {position >= steps.indexOf("accent")
          ? message(
              "accent",
              <OnboardingAccentStep
                options={OUTER_IDENTITY_PALETTE}
                value={accent}
                onChange={setAccent}
                onBack={() => setStep("name")}
                onConfirm={() => setStep("bot")}
                disabled={step !== "accent"}
              />,
            )
          : null}
        {position >= steps.indexOf("bot")
          ? message(
              "bot",
              <OnboardingBotStep
                name={botName}
                avatar={botAvatar}
                nameError={nameError}
                avatarError={avatarError}
                confirmed={step !== "bot"}
                onNameChange={(value) => {
                  setBotName(value)
                  setNameError(undefined)
                }}
                onAvatarChange={(file) => {
                  if (
                    !Schema.is(BotAvatar)({ type: file.type, size: file.size })
                  ) {
                    setAvatarError("Choose a PNG, JPG, WebP or GIF up to 5 MB.")
                    return
                  }
                  setAvatarError(undefined)
                  Effect.runFork(
                    readSpaceAvatar(file).pipe(
                      Effect.tap((avatar) =>
                        Effect.sync(() => setBotAvatar(avatar)),
                      ),
                      Effect.catch((error) =>
                        Effect.sync(() => setAvatarError(error)),
                      ),
                    ),
                  )
                }}
                onBack={() => setStep("accent")}
                onConfirm={() => {
                  if (!Schema.is(DisplayName)(botName.trim())) {
                    setNameError("Enter a name of up to 80 characters.")
                    return
                  }
                  if (agentCatalog.length === 0 && !member)
                    refreshMarketplaces()
                  setStep("agents")
                }}
              />,
            )
          : null}
        {position >= steps.indexOf("agents")
          ? message(
              "agents",
              <>
                <OnboardingAgentsStep
                  agents={agentCatalog.map((plugin) => ({
                    ...plugin,
                    detected: detected.includes(plugin.id),
                  }))}
                  selected={agentIds}
                  confirmed={step !== "agents"}
                  onBack={() => setStep("bot")}
                  onToggle={(id) => {
                    setDefaults(undefined)
                    setSelectedAgents(
                      agentIds.includes(id)
                        ? agentIds.filter((entry) => entry !== id)
                        : [...agentIds, id],
                    )
                  }}
                  loading={(!snapshot && !runtimes.loadFailed) || policyLoading}
                  emptyMessage={agentsEmptyMessage}
                  onRetry={member ? undefined : refreshMarketplaces}
                  retrying={runtimes.pending}
                  confirmDisabled={!snapshot || installationPending}
                  downloads={installRequested ? downloads : []}
                  awaitingPacks={
                    installRequested
                      ? selectedEntries
                          .filter(
                            (entry) =>
                              entry.runnable.state === "acquiring" ||
                              entry.runnable.state === "unchecked",
                          )
                          .map((entry) => entry.pluginId)
                      : []
                  }
                  installation={
                    installationPending
                      ? {
                          installed: plugins?.catalog.installed ?? [],
                          progress: (plugins?.installationProgress ?? []).map(
                            (entry) => ({
                              ...entry,
                              operationName:
                                entry.installingPluginId &&
                                entry.installingPluginId !== entry.pluginId
                                  ? (catalog.find(
                                      (plugin) =>
                                        plugin.id === entry.installingPluginId,
                                    )?.name ?? entry.installingPluginId)
                                  : undefined,
                            }),
                          ),
                        }
                      : undefined
                  }
                  onConfirm={() => {
                    setSelectedAgents(agentIds)
                    setInstallRequested(true)
                    runtimes.onCommand({
                      kind: "download_plugins",
                      pluginIds: agentIds,
                    })
                  }}
                />
                {runtimes.error ? (
                  <Text tone="critical">{runtimes.error}</Text>
                ) : null}
                {failedDownloads.map((failure) => (
                  <Text key={failure.pluginId} tone="critical">
                    {failure.message}
                  </Text>
                ))}
              </>,
            )
          : null}
        {position >= steps.indexOf("connections")
          ? message(
              "connections",
              <>
                <OnboardingAccountConnectionsStep
                  options={connectionOptions}
                  accountCount={connectedAccountIds.size}
                  importingId={importing?.id}
                  connecting={providers.pending || providers.signIn.pending}
                  onImportAccounts={(id) => {
                    if (importing) return
                    const entry = importable.find(
                      (entry) => `import:${entry.pluginId}` === id,
                    )
                    if (entry?.signIn.accountImport) {
                      setImporting({
                        id,
                        previousExecutionId: accountImportExecutionId,
                      })
                      accountImportAction.execute({
                        kind: "import_accounts",
                        source: entry.signIn.accountImport.source,
                      })
                    }
                  }}
                  onConnect={() => undefined}
                  onOpenConnection={(id) =>
                    setConnecting((current) => ({
                      id,
                      revision: (current?.revision ?? 0) + 1,
                    }))
                  }
                  confirmed={step !== "connections"}
                  disabled={runtimes.pending}
                  onBack={() => setStep("agents")}
                  onConfirm={() => {
                    loadModels()
                    setStep("model")
                  }}
                />
                {runtimes.error ? (
                  <Text tone="critical">{runtimes.error}</Text>
                ) : null}
                {!importing &&
                accountImportLatest._tag === "expected-failure" ? (
                  <div role="alert">
                    <Text tone="critical">
                      {accountImportLatest.presentation.label}
                    </Text>
                  </div>
                ) : null}
                {providers.failed ? (
                  <>
                    <Text tone="critical">
                      Accounts could not be loaded or connected.
                    </Text>
                    <Button
                      onPress={() => providers.onCommand({ kind: "list" })}
                    >
                      Try again
                    </Button>
                  </>
                ) : null}
                {provider && providers.snapshot ? (
                  <ProviderConnectionFields
                    key={`${provider.id}:${connecting?.revision}`}
                    provider={provider}
                    snapshot={providers.snapshot}
                    pending={providers.pending}
                    failed={providers.failed}
                    signIn={providers.signIn}
                    onCommand={providers.onCommand}
                    onSignIn={providers.onSignIn}
                  />
                ) : null}
              </>,
            )
          : null}
        {position >= steps.indexOf("model")
          ? message(
              "model",
              <>
                {mainError ? <Text tone="critical">{mainError}</Text> : null}
                <OnboardingModelStep
                  name={name}
                  loading={mainPending}
                  downloads={downloads}
                  expiredSignIn={
                    expiredRoute === undefined
                      ? undefined
                      : providerName(expiredRoute.credentialProviderId)
                  }
                  options={choices.map(modelOption)}
                  permissionOptions={permissionChoices.map(modelOption)}
                  selected={choiceId}
                  reasoning={
                    defaultReasoning.kind === "set"
                      ? defaultReasoning.value
                      : undefined
                  }
                  permissionReasoning={
                    reviewReasoning.kind === "set"
                      ? reviewReasoning.value
                      : undefined
                  }
                  onSelectReasoning={setReasoning}
                  onSelectPermissionReasoning={setPermissionReasoning}
                  onSelect={setChoiceId}
                  voiceOptions={voiceOptions}
                  selectedVoice={selectedVoice}
                  onSelectVoice={setVoiceId}
                  selectedPermission={selectedPermission}
                  onSelectPermission={setPermissionId}
                  dictationOptions={dictationServices.map((service) => ({
                    id: service.dictationServiceId,
                    label: service.displayName,
                  }))}
                  selectedDictation={selectedDictation}
                  onSelectDictation={setDictationId}
                  confirmed={step !== "model"}
                  skipped={step === "create" && defaults === undefined}
                  onSkip={() => {
                    setDefaults(undefined)
                    setStep("create")
                  }}
                  onBack={() => setStep("connections")}
                  onConfirm={() => {
                    const choice = choices.find(
                      (choice) => choice.choiceId === choiceId,
                    )
                    const permissionChoice = permissionChoices.find(
                      (choice) => choice.choiceId === selectedPermission,
                    )
                    if (
                      !choice?.modelRouteRef ||
                      !permissionChoice?.modelRouteRef ||
                      mainPending
                    )
                      return
                    const execution: ExecutionSelectionTuple = {
                      processorId: choice.processorId,
                      modelRouteRef: choice.modelRouteRef,
                      reasoning: defaultReasoning,
                      speed: { kind: "standard" },
                    }
                    const voice = voiceOptions.find(
                      (option) => option.id === selectedVoice,
                    )?.execution
                    const permission: ExecutionSelectionTuple = {
                      processorId: permissionChoice.processorId,
                      modelRouteRef: permissionChoice.modelRouteRef,
                      reasoning: reviewReasoning,
                      speed: { kind: "standard" },
                    }
                    setDefaults({
                      schemaVersion: SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
                      processorSelection: {
                        mode: "selected",
                        processorIds: [
                          ...new Set([
                            ...selectedProcessorIds,
                            permission.processorId,
                            ...(voice ? [voice.processorId] : []),
                          ]),
                        ],
                      },
                      default: execution,
                      permission,
                      ...(voice ? { voice } : {}),
                    })
                    setStep("create")
                  }}
                />
              </>,
            )
          : null}
        {step === "create"
          ? message(
              "create",
              <MessageForm label="Create your bot">
                <Text>{`Ready to create ${name}?`}</Text>
                <Text>{`${installedSelection?.length ?? 0} coding agents selected. ${defaults ? "Your selected models and appearance will be saved." : "Your appearance will be saved. You can choose models later in Settings."}`}</Text>
                {completionError || createError ? (
                  <Text tone="critical">{completionError ?? createError}</Text>
                ) : null}
                <MessageConfirmation
                  disabled={completionPending || readingAvatar}
                  loading={completionPending || readingAvatar}
                  loadingLabel="Creating"
                  confirmLabel={`Create “${name}”`}
                  onBack={() => setStep("model")}
                  onConfirm={create}
                />
              </MessageForm>,
            )
          : null}
      </OnboardingLayout>
    )
  }
}

export function OnboardingSetupError({
  accountHistory,
  continuation,
}: {
  readonly continuation?: OnboardingContinuation
  readonly accountHistory?: OnboardingAccountHistory
}) {
  return (
    <OnboardingLayout step={0} continuation={continuation}>
      {accountHistory && !continuation ? (
        <OnboardingAccount history={accountHistory} />
      ) : null}
      <Message
        messageId="onboarding-unavailable"
        sender="Otto"
        timestamp="Just now"
      >
        <Text tone="critical">Setup could not be loaded.</Text>
        <Button onPress={() => window.location.reload()}>Try again</Button>
      </Message>
    </OnboardingLayout>
  )
}
