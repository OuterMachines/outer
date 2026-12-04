import type { SpaceExecutionSetup } from "@outer/gate/contracts/space-messages"
import { useAction } from "@outer/constellation/react-dom"
import { SetupConversationCompleteAction } from "#internal/setup"
import { readSpaceAvatar } from "#space-message-actions"
import { onboardingModelReasoning } from "#internal/onboarding-model-reasoning"
import {
  Composer,
  OnboardingTransition,
  OnboardingBotStep,
  OnboardingModelStep,
  Markdown,
  Message,
  MessageConfirmation,
  MessageForm,
  MessageFormField,
  OptionListActions,
  OnboardingAccentStep,
  OnboardingAccentTheme,
  OnboardingPluginsStep,
  OnboardingAgentsStep,
  OnboardingAccountConnectionsStep,
  SpaceThreadPane,
  TitleTrigger,
  Transcript,
  Text,
  WindowBackground,
  WorkspaceLayout,
} from "@outer/ui-react"
import {
  SpaceExecutionDefaultsSchema,
  SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-selection"
import {
  availableOnboardingVoiceModels,
  resolveOnboardingVoiceModel,
} from "#internal/onboarding-model-fixture"
import ottoAvatar from "@outer/client/otto-avatar.png"
import { useState } from "react"
import { useAvatarPreview } from "#internal/avatar-preview"
import { Effect, Schema } from "effect"
import {
  validateOnboardingAccountFields,
  type OnboardingAccountValidationError,
} from "#internal/onboarding-account-validation"
import { OUTER_IDENTITY_PALETTE } from "#internal/identity-palette"
import {
  ONBOARDING_PLUGINS_FIXTURE,
  ONBOARDING_AGENT_PLUGIN_IDS,
} from "#internal/onboarding-plugins-fixture"
import {
  SETUP_FIXTURE_CODEX_CONNECTIONS,
  SETUP_FIXTURE_CLAUDE_CONNECTIONS,
  SETUP_FIXTURE_PROCESSORS,
  SETUP_FIXTURE_MAIN,
} from "#internal/setup-fixture"
import {
  ONBOARDING_IMPORT_CHOICES,
  ONBOARDING_PROVIDERS,
  onboardingFixtureImports,
  onboardingFixtureConnection,
  mergeOnboardingConnections,
  reconcileOnboardingPlugins,
  type OnboardingConnection,
} from "#internal/onboarding-accounts-fixture"

const BotNameSchema = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isMaxLength(80),
)
const BotAvatarSchema = Schema.Struct({
  type: Schema.Literals(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  size: Schema.Number.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(5 * 1024 * 1024),
  ),
})

export function OuterOnboardingConversation() {
  const desktop =
    document.documentElement.getAttribute("data-outer-platform") === "desktop"
  const completion = useAction(SetupConversationCompleteAction)
  const completing =
    completion.state.active.length > 0 || completion.state.queued.length > 0
  const completionError =
    completion.state.latest._tag === "expected-failure"
      ? completion.state.latest.presentation.label
      : undefined
  const [createError, setCreateError] = useState<string>()
  const [botName, setBotName] = useState("Otto")
  const { avatar: botAvatar, select: selectBotAvatar } =
    useAvatarPreview(ottoAvatar)
  const [botNameError, setBotNameError] = useState<string>()
  const [botAvatarError, setBotAvatarError] = useState<string>()
  const [botConfirmed, setBotConfirmed] = useState(false)
  const spaceName = botName.trim() || "Otto"
  const [accountChoice, setAccountChoice] = useState<string>()
  const [step, setStep] = useState<
    | "choice"
    | "account"
    | "accent"
    | "plugins"
    | "agents"
    | "connections"
    | "bot"
    | "model"
    | "create"
  >("choice")
  const [selectedPlugins, setSelectedPlugins] = useState<ReadonlyArray<string>>(
    () =>
      ONBOARDING_PLUGINS_FIXTURE.filter((plugin) => plugin.defaultSelected).map(
        (plugin) => plugin.id,
      ),
  )
  const [pluginsConfirmed, setPluginsConfirmed] = useState(false)
  const [selectedAgents, setSelectedAgents] = useState<ReadonlyArray<string>>(
    () =>
      SETUP_FIXTURE_PROCESSORS.filter(
        (agent) =>
          agent.runnable.state === "ready" && agent.runnable.via === "local",
      ).map((agent) => agent.pluginId),
  )
  const [agentsConfirmed, setAgentsConfirmed] = useState(false)
  const detectedAgentIds = SETUP_FIXTURE_PROCESSORS.filter(
    (agent) =>
      agent.runnable.state === "ready" && agent.runnable.via === "local",
  ).map((agent) => agent.pluginId)
  const agentCatalog = ONBOARDING_PLUGINS_FIXTURE.filter((plugin) =>
    ONBOARDING_AGENT_PLUGIN_IDS.includes(plugin.id),
  ).map((plugin) => ({
    ...plugin,
    name:
      SETUP_FIXTURE_PROCESSORS.find((entry) => entry.pluginId === plugin.id)
        ?.displayName ?? plugin.name,
  }))
  const agents = agentCatalog.map((agent) => ({
    ...agent,
    detected: detectedAgentIds.includes(agent.id),
  }))
  const [agentRequirements, setAgentRequirements] = useState<
    ReadonlyArray<string>
  >([])
  const [connections, setConnections] = useState<
    ReadonlyArray<OnboardingConnection>
  >([])
  const [importedAgents, setImportedAgents] = useState<ReadonlyArray<string>>(
    [],
  )
  const [accountsConfirmed, setAccountsConfirmed] = useState(false)
  const importableAgents = agents.filter(
    (agent) =>
      agent.detected &&
      selectedPlugins.includes(agent.id) &&
      ONBOARDING_IMPORT_CHOICES.some((choice) => choice.agentId === agent.id),
  )
  const [voiceChoice, setVoiceChoice] = useState<string | null>()
  const voiceOptions = availableOnboardingVoiceModels(
    selectedPlugins,
    connections,
  )
  const selectedVoice = resolveOnboardingVoiceModel(voiceOptions, voiceChoice)
  const [botCreated, setBotCreated] = useState(false)
  const [defaultChoice, setDefaultChoice] = useState<string>()
  const [permissionChoice, setPermissionChoice] = useState<string>()
  const [reasoning, setReasoning] = useState<string>()
  const [permissionReasoning, setPermissionReasoning] = useState<string>()
  const [executionDefaults, setExecutionDefaults] =
    useState<typeof SpaceExecutionDefaultsSchema.Type>()
  const availableChoice = (choice: SpaceExecutionSetup["choices"][number]) => {
    if (
      !choice.available ||
      !choice.modelRouteRef ||
      !selectedPlugins.includes(choice.processorId)
    )
      return false
    const localAgent = SETUP_FIXTURE_PROCESSORS.find(
      (agent) => agent.processorId === choice.processorId,
    )
    if (
      localAgent?.runnable.via === "local" &&
      localAgent.signIn.state === "signed_in"
    )
      return true
    return connections.some(
      (connection) =>
        connection.connected &&
        (choice.providerId
          ? connection.providerId === choice.providerId
          : choice.processorId === "codex"
            ? connection.providerId === "openai-codex"
            : choice.processorId === "claude" &&
              ["claude-code", "anthropic"].includes(connection.providerId)),
    )
  }
  const modelChoices = (SETUP_FIXTURE_MAIN.execution?.choices ?? []).filter(
    availableChoice,
  )
  const permissionChoices = (
    SETUP_FIXTURE_MAIN.execution?.permissionChoices ??
    SETUP_FIXTURE_MAIN.execution?.choices ??
    []
  ).filter(availableChoice)
  const defaultReasoning = onboardingModelReasoning(
    modelChoices.find((choice) => choice.choiceId === defaultChoice)?.variants,
    reasoning,
  )
  const reviewReasoning = onboardingModelReasoning(
    permissionChoices.find(
      (choice) => choice.choiceId === (permissionChoice ?? defaultChoice),
    )?.variants,
    permissionReasoning,
  )
  const modelOption = (choice: SpaceExecutionSetup["choices"][number]) => ({
    id: choice.choiceId,
    label: choice.label,
    available: availableChoice(choice),
    variants: choice.variants,
    provider:
      SETUP_FIXTURE_MAIN.execution?.providers.find(
        (provider) =>
          provider.id === (choice.credentialProviderId ?? choice.providerId),
      )?.name ??
      choice.credentialProviderId ??
      choice.providerId ??
      undefined,
    agent:
      SETUP_FIXTURE_MAIN.execution?.processors.find(
        (processor) => processor.processorId === choice.processorId,
      )?.label ?? choice.processorId,
  })
  const position = {
    choice: 0,
    account: 1,
    accent: 2,
    bot: 3,
    agents: 4,
    plugins: 5,
    connections: 6,
    model: 7,
    create: 8,
  }[step]
  const choosingAccount = step === "choice"
  const [accent, setAccent] = useState("sky")
  const accentColor = OUTER_IDENTITY_PALETTE.find(
    (color) => color.id === accent,
  )?.value
  const [account, setAccount] = useState({
    url: "",
    username: "",
    password: "",
    confirmPassword: "",
  })
  const [error, setError] = useState<OnboardingAccountValidationError>()
  const creatingAccount = accountChoice === "create"
  const accountTitle = creatingAccount
    ? "Create your account"
    : "Sign in to Outer on another computer"
  return (
    <OnboardingAccentTheme color={accentColor ?? "#55c2fb"}>
      <OnboardingTransition leaving={completing}>
        <WindowBackground label="Outer onboarding">
          <WorkspaceLayout
            surface={desktop ? "material" : "canvas"}
            titlebarInset={desktop}
          >
            <SpaceThreadPane
              label={spaceName}
              followSignal={position}
              repeatArrivals
              header={
                <TitleTrigger
                  label={spaceName}
                  avatar={botAvatar}
                  onPress={() => undefined}
                />
              }
              composer={
                <Composer
                  label={`Message ${spaceName}`}
                  senderColor={accentColor}
                  value=""
                  onValueChange={() => undefined}
                  onSubmit={() => undefined}
                  onAttach={() => undefined}
                  onVoice={() => undefined}
                  disabled
                />
              }
            >
              <Transcript label="Onboarding conversation" gap={0}>
                <Message
                  messageId="onboarding-welcome"
                  sender={spaceName}
                  timestamp="Just now"
                >
                  <Markdown source="Welcome to Outer! I’ll help you get set up, one step at a time." />
                </Message>
                <Message
                  messageId="onboarding-account-choice"
                  sender={spaceName}
                  timestamp="Just now"
                  spacing={8}
                >
                  <MessageForm label="Account setup">
                    <Markdown source="New to Outer? Create an account. Already using Outer on another computer? Sign in to it from here." />
                    <OptionListActions
                      label="Account setup"
                      selectedValue={accountChoice}
                      onSelect={(choice) => {
                        setAccountChoice(choice)
                        setStep("account")
                      }}
                      disabled={!choosingAccount}
                      options={[
                        {
                          value: "create",
                          label: "Create an account",
                        },
                        {
                          value: "connect",
                          label: "Sign in to Outer on another computer",
                        },
                      ]}
                    />
                  </MessageForm>
                </Message>
                {choosingAccount ? null : (
                  <Message
                    messageId="onboarding-account-form"
                    sender={spaceName}
                    timestamp="Just now"
                    spacing={8}
                  >
                    <MessageForm
                      label={accountTitle}
                      noValidate
                      onInput={() => setError(undefined)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setError(undefined)
                      }}
                      onSubmit={(event) => {
                        const next = validateOnboardingAccountFields(
                          creatingAccount,
                          account,
                        )
                        setError(next)
                        if (next) {
                          const field = event.currentTarget.elements.namedItem(
                            next.field,
                          )
                          if (field instanceof HTMLInputElement) field.focus()
                        } else {
                          setStep("accent")
                        }
                      }}
                    >
                      <Markdown
                        source={
                          creatingAccount
                            ? "Let’s create your account."
                            : "On the computer your Outer runs on, open Computers and choose Connect a device. Paste its App link here, or enter that computer’s address, then sign in there."
                        }
                      />
                      {creatingAccount ? null : (
                        <MessageFormField
                          label="Address or App link"
                          name="url"
                          disabled={step !== "account"}
                          error={
                            error?.field === "url" ? error.message : undefined
                          }
                          type="url"
                          placeholder="Paste the App link, or enter the address"
                          autoComplete="url"
                          value={account.url}
                          onChange={(event) =>
                            setAccount({
                              ...account,
                              url: event.currentTarget.value,
                            })
                          }
                          required
                        />
                      )}
                      <MessageFormField
                        label="Username"
                        name="username"
                        disabled={step !== "account"}
                        error={
                          error?.field === "username"
                            ? error.message
                            : undefined
                        }
                        placeholder={
                          creatingAccount
                            ? "Choose a username"
                            : "Enter your username"
                        }
                        value={account.username}
                        onChange={(event) =>
                          setAccount({
                            ...account,
                            username: event.currentTarget.value,
                          })
                        }
                        autoComplete="username"
                        autoCapitalize="none"
                        spellCheck={false}
                        required
                      />
                      <MessageFormField
                        label="Password"
                        name="password"
                        disabled={step !== "account"}
                        error={
                          error?.field === "password"
                            ? error.message
                            : undefined
                        }
                        type="password"
                        placeholder={
                          creatingAccount
                            ? "Create a password"
                            : "Enter your password"
                        }
                        autoComplete={
                          creatingAccount ? "new-password" : "current-password"
                        }
                        value={account.password}
                        onChange={(event) =>
                          setAccount({
                            ...account,
                            password: event.currentTarget.value,
                          })
                        }
                        required
                      />
                      {creatingAccount ? (
                        <MessageFormField
                          label="Confirm password"
                          name="confirmPassword"
                          disabled={step !== "account"}
                          error={
                            error?.field === "confirmPassword"
                              ? error.message
                              : undefined
                          }
                          type="password"
                          placeholder="Re-enter your password"
                          autoComplete="new-password"
                          value={account.confirmPassword}
                          onChange={(event) =>
                            setAccount({
                              ...account,
                              confirmPassword: event.currentTarget.value,
                            })
                          }
                          required
                        />
                      ) : null}
                      <MessageConfirmation
                        submit
                        disabled={step !== "account"}
                        onBack={() => {
                          setError(undefined)
                          setAccountChoice(undefined)
                          setStep("choice")
                        }}
                      />
                    </MessageForm>
                  </Message>
                )}
                {position >= 2 ? (
                  <Message
                    messageId="onboarding-accent"
                    sender={spaceName}
                    timestamp="Just now"
                    spacing={8}
                  >
                    <OnboardingAccentStep
                      options={OUTER_IDENTITY_PALETTE}
                      value={accent}
                      onChange={setAccent}
                      onBack={() => setStep("account")}
                      onConfirm={() => setStep("bot")}
                      disabled={step !== "accent"}
                    />
                  </Message>
                ) : null}
                {position >= 3 ? (
                  <>
                    <Message
                      messageId="onboarding-bot-intro"
                      sender={spaceName}
                      timestamp="Just now"
                      spacing={8}
                    >
                      <Markdown source="Let’s set up your bot." />
                    </Message>
                    <Message
                      messageId="onboarding-bot-form"
                      sender={spaceName}
                      timestamp="Just now"
                      spacing={8}
                    >
                      <OnboardingBotStep
                        name={botName}
                        avatar={botAvatar}
                        nameError={botNameError}
                        avatarError={botAvatarError}
                        confirmed={botConfirmed}
                        onNameChange={(name) => {
                          setBotName(name)
                          setBotNameError(undefined)
                        }}
                        onAvatarChange={(file) => {
                          if (
                            !Schema.is(BotAvatarSchema)({
                              type: file.type,
                              size: file.size,
                            })
                          ) {
                            setBotAvatarError(
                              "Choose a PNG, JPG, WebP or GIF up to 5 MB.",
                            )
                            return
                          }
                          setBotAvatarError(undefined)
                          selectBotAvatar(file)
                        }}
                        onBack={() => {
                          setBotConfirmed(false)
                          setStep("accent")
                        }}
                        onConfirm={() => {
                          if (!Schema.is(BotNameSchema)(botName)) {
                            setBotNameError("Enter a name for your bot.")
                            return
                          }
                          setBotConfirmed(true)
                          setStep("agents")
                        }}
                      />
                    </Message>
                  </>
                ) : null}
                {position >= 4 ? (
                  <Message
                    messageId="onboarding-agents"
                    sender={spaceName}
                    timestamp="Just now"
                    spacing={8}
                  >
                    <OnboardingAgentsStep
                      agents={agents}
                      selected={selectedAgents}
                      onToggle={(id) =>
                        setSelectedAgents((current) =>
                          current.includes(id)
                            ? current.filter((agent) => agent !== id)
                            : [...current, id],
                        )
                      }
                      confirmed={agentsConfirmed}
                      onConfirm={() => {
                        setSelectedPlugins((current) =>
                          reconcileOnboardingPlugins(
                            current,
                            agentRequirements,
                            selectedAgents,
                          ),
                        )
                        setAgentRequirements(selectedAgents)
                        setAgentsConfirmed(true)
                        setPluginsConfirmed(false)
                        setStep("plugins")
                      }}
                      onBack={() => {
                        setAgentsConfirmed(false)
                        setPluginsConfirmed(false)
                        setStep("bot")
                      }}
                    />
                  </Message>
                ) : null}
                {position >= 5 ? (
                  <Message
                    messageId="onboarding-plugins"
                    sender={spaceName}
                    timestamp="Just now"
                    spacing={8}
                  >
                    <OnboardingPluginsStep
                      options={ONBOARDING_PLUGINS_FIXTURE}
                      value={selectedPlugins}
                      onChange={(plugins) => {
                        setSelectedPlugins(plugins)
                        setSelectedAgents((current) =>
                          current.filter((id) => plugins.includes(id)),
                        )
                      }}
                      confirmed={pluginsConfirmed}
                      disabled={step !== "plugins"}
                      confirmationMessage="Plugins are ready."
                      onConfirm={() => {
                        setPluginsConfirmed(true)
                        setAccountsConfirmed(false)
                        setStep("connections")
                      }}
                      onBack={() => {
                        setPluginsConfirmed(false)
                        setAgentsConfirmed(false)
                        setStep("agents")
                      }}
                    />
                  </Message>
                ) : null}
                {position >= 6 ? (
                  <Message
                    messageId="onboarding-account-connections"
                    sender={spaceName}
                    timestamp="Just now"
                    spacing={8}
                  >
                    <OnboardingAccountConnectionsStep
                      options={[
                        ...importableAgents.map((agent) => ({
                          ...agent,
                          canImport: true,
                          imported: importedAgents.includes(agent.id),
                          connected: false,
                          methods: [],
                        })),
                        ...ONBOARDING_PROVIDERS.filter(
                          (provider) =>
                            provider.sourcePlugin &&
                            selectedPlugins.includes(provider.sourcePlugin.id),
                        ).map((provider) => ({
                          id: `provider:${provider.id}`,
                          name: provider.name,
                          monogram: provider.name.slice(0, 2),
                          sourcePlugin: provider.sourcePlugin,
                          canImport: false,
                          imported: false,
                          connected: connections.some(
                            (connection) =>
                              connection.providerId === provider.id &&
                              connection.connected,
                          ),
                          methods:
                            provider.id === "claude-code"
                              ? SETUP_FIXTURE_CLAUDE_CONNECTIONS.filter(
                                  (method) => method.providerId === provider.id,
                                )
                              : provider.id === "openai-codex"
                                ? SETUP_FIXTURE_CODEX_CONNECTIONS.filter(
                                    (method) =>
                                      method.providerId === provider.id,
                                  )
                                : provider.methods.map((method) => ({
                                    providerId: provider.id,
                                    label: method.label,
                                    instructions: null,
                                  })),
                        })),
                      ]}
                      onImportAccounts={(id) => {
                        if (
                          !pluginsConfirmed ||
                          !importableAgents.some((agent) => agent.id === id)
                        )
                          return
                        const choice = ONBOARDING_IMPORT_CHOICES.find(
                          (entry) => entry.agentId === id,
                        )
                        if (!choice?.command) return
                        const incoming = onboardingFixtureImports(
                          choice.command.source,
                        )
                        setConnections((current) =>
                          mergeOnboardingConnections(current, incoming),
                        )
                        setImportedAgents((current) => [
                          ...new Set([...current, id]),
                        ])
                      }}
                      accountCount={connections.length}
                      onConnect={(providerId) => {
                        setConnections((current) =>
                          mergeOnboardingConnections(current, [
                            onboardingFixtureConnection(providerId, 1),
                          ]),
                        )
                      }}
                      confirmed={accountsConfirmed}
                      onConfirm={() => {
                        setAccountsConfirmed(true)
                        setStep("model")
                      }}
                      onBack={() => {
                        setPluginsConfirmed(false)
                        setStep("plugins")
                      }}
                    />
                  </Message>
                ) : null}
                {position >= 7 ? (
                  <Message
                    messageId="onboarding-default-model"
                    sender={spaceName}
                    timestamp="Just now"
                    spacing={8}
                  >
                    <OnboardingModelStep
                      name={spaceName}
                      options={modelChoices.map(modelOption)}
                      permissionOptions={permissionChoices.map(modelOption)}
                      voiceOptions={voiceOptions}
                      selectedVoice={selectedVoice}
                      selectedPermission={permissionChoice ?? defaultChoice}
                      onSelectPermission={(id) => {
                        setPermissionChoice(id)
                        setExecutionDefaults(undefined)
                      }}
                      onSelectVoice={(id) => {
                        setVoiceChoice(id)
                        setExecutionDefaults(undefined)
                      }}
                      selected={defaultChoice}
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
                      onSelectReasoning={(value) => {
                        setReasoning(value)
                        setExecutionDefaults(undefined)
                      }}
                      onSelectPermissionReasoning={(value) => {
                        setPermissionReasoning(value)
                        setExecutionDefaults(undefined)
                      }}
                      onSelect={(id) => {
                        setDefaultChoice(id)
                        setExecutionDefaults(undefined)
                      }}
                      confirmed={step !== "model"}
                      skipped={
                        step === "create" && executionDefaults === undefined
                      }
                      onSkip={() => {
                        setExecutionDefaults(undefined)
                        setBotCreated(false)
                        setStep("create")
                      }}
                      onBack={() => {
                        setAccountsConfirmed(false)
                        setExecutionDefaults(undefined)
                        setStep("connections")
                      }}
                      onConfirm={() => {
                        const choice = modelChoices.find(
                          (entry) => entry.choiceId === defaultChoice,
                        )
                        const permission = permissionChoices.find(
                          (entry) =>
                            entry.choiceId ===
                            (permissionChoice ?? defaultChoice),
                        )
                        if (
                          !choice?.modelRouteRef ||
                          !permission?.modelRouteRef
                        )
                          return
                        setExecutionDefaults(
                          Schema.decodeUnknownSync(
                            SpaceExecutionDefaultsSchema,
                          )({
                            schemaVersion:
                              SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
                            processorSelection: {
                              mode: "all",
                            },
                            ...(selectedVoice
                              ? {
                                  voice: voiceOptions.find(
                                    (option) => option.id === selectedVoice,
                                  )?.execution,
                                }
                              : {}),
                            default: {
                              processorId: choice.processorId,
                              modelRouteRef: choice.modelRouteRef,
                              reasoning: defaultReasoning,
                              speed: { kind: "standard" },
                            },
                            permission: {
                              processorId: permission.processorId,
                              modelRouteRef: permission.modelRouteRef,
                              reasoning: reviewReasoning,
                              speed: { kind: "standard" },
                            },
                          }),
                        )
                        setBotCreated(false)
                        setStep("create")
                      }}
                    />
                  </Message>
                ) : null}
                {step === "create" ? (
                  <Message
                    messageId="onboarding-create-bot"
                    sender={spaceName}
                    timestamp="Just now"
                    spacing={8}
                  >
                    <MessageForm label="Create your bot">
                      {completionError || createError ? (
                        <Text tone="critical">
                          {completionError ?? createError}
                        </Text>
                      ) : null}
                      <Text>{`Ready to create ${spaceName}?`}</Text>
                      <MessageConfirmation
                        disabled={botCreated && !completionError}
                        confirmLabel={
                          botCreated && !completionError
                            ? "Creating…"
                            : `Create “${spaceName}”`
                        }
                        onBack={() => {
                          setBotConfirmed(false)
                          setStep("model")
                        }}
                        onConfirm={() => {
                          if (completing) return
                          setBotCreated(true)
                          setCreateError(undefined)
                          void Effect.runPromise(
                            Effect.gen(function* () {
                              const avatar = botAvatar.startsWith("blob:")
                                ? yield* Effect.tryPromise({
                                    try: async () => {
                                      const response = await fetch(botAvatar)
                                      const blob = await response.blob()
                                      return new File([blob], "avatar", {
                                        type: blob.type,
                                      })
                                    },
                                    catch: () =>
                                      "The avatar could not be loaded.",
                                  }).pipe(Effect.flatMap(readSpaceAvatar))
                                : botAvatar
                              completion.execute({
                                patch: {
                                  displayName: spaceName,
                                  spaceAvatar: avatar,
                                  spaceColor: accent,
                                },
                                ...(executionDefaults
                                  ? { defaults: executionDefaults }
                                  : {}),
                              })
                            }).pipe(
                              Effect.catch((error) =>
                                Effect.sync(() => {
                                  setCreateError(error)
                                  setBotCreated(false)
                                }),
                              ),
                            ),
                          )
                        }}
                      />
                    </MessageForm>
                  </Message>
                ) : null}
              </Transcript>
            </SpaceThreadPane>
          </WorkspaceLayout>
        </WindowBackground>
      </OnboardingTransition>
    </OnboardingAccentTheme>
  )
}
