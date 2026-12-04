import type { ResourceObserverPublisher } from "@outer/constellation"
import {
  PROCESSOR_SETUP_STATUS_SCHEMA_VERSION,
  type ProcessorSetupEntry,
} from "@outer/gate/contracts/processor-setup"
import {
  type UserSetupState,
  USER_SETUP_STATE_SCHEMA_VERSION,
} from "@outer/gate/contracts/user-setup"
import {
  normalizeProviderAuthToken,
  ProviderAuthTokenSchema,
} from "@outer/gate/contracts/users-auth"
import { Clock, Duration, Effect, Layer, Queue, Schema } from "effect"

import { PLUGINS_FIXTURE_CATALOG } from "#internal/plugins-fixture"
import type { SetupPlugins } from "#internal/setup-contract"

import { OuterClientSetup, type OuterClientSetupService } from "#internal/setup"
import {
  type SetupGateStateSchema,
  type SetupMainSpace,
  type OuterClientSetupUnavailable,
  SetupMainSpaceSchema,
  type SetupProcessorsSnapshot,
  setupUnavailable,
} from "#internal/setup-contract"

const route = (routeId: string) => ({
  kind: "model_route" as const,
  accessProviderId: "fixture",
  routeId,
})

const entry = (
  overrides: Partial<ProcessorSetupEntry> &
    Pick<ProcessorSetupEntry, "pluginId" | "displayName">,
): ProcessorSetupEntry => ({
  processorId: overrides.pluginId,
  description: null,
  source: "product",
  default: true,
  installed: true,
  enabled: true,
  marketplace: null,
  runnable: { state: "ready", via: "local", version: null, summary: null },
  signIn: {
    state: "signed_in",
    via: "custody",
    method: null,
    connectedProviderIds: [],
    accountImport: null,
    connections: [],
  },
  options: [],
  ...overrides,
})

export const SETUP_FIXTURE_CLAUDE_CONNECTIONS: ProcessorSetupEntry["signIn"]["connections"] =
  [
    {
      providerId: "claude-code",
      providerName: "Claude Code",
      method: "token",
      label: "Claude setup token",
      instructions:
        "Run `claude setup-token` in Terminal, then paste the token here.",
    },
    {
      providerId: "anthropic",
      providerName: "Anthropic",
      method: "api_key",
      label: "API Key",
      instructions: null,
    },
  ]

const SETUP_FIXTURE_API_KEY_PROVIDER_ID = "fixture-api-key"

export const SETUP_FIXTURE_CODEX_CONNECTIONS: ProcessorSetupEntry["signIn"]["connections"] =
  [
    {
      providerId: "openai-codex",
      providerName: "ChatGPT",
      method: "device_code",
      label: "ChatGPT sign-in",
      instructions:
        "Device code sign-in may need to be turned on in ChatGPT's security settings.",
    },
    {
      providerId: SETUP_FIXTURE_API_KEY_PROVIDER_ID,
      providerName: "OpenAI",
      method: "api_key",
      label: "OpenAI API key",
      instructions: null,
    },
  ]

const SETUP_FIXTURE_RUNTIME_PACKS = new Map([
  ["claude", "anthropic.claude-code"],
  ["codex", "openai.codex"],
  ["opencode", "opencode.cli"],
])
const SETUP_FIXTURE_RUNTIME_PACK_BYTES = 96 * 1024 * 1024
const SETUP_FIXTURE_RUNTIME_PACK_MS = 4000

const SETUP_FIXTURE_DEVICE_CODE = "FXTR-4821"
const SETUP_FIXTURE_DEVICE_CODE_POLLS = 5

export const SETUP_FIXTURE_PROCESSORS: ReadonlyArray<ProcessorSetupEntry> = [
  entry({
    pluginId: "claude",
    displayName: "Claude",
    runnable: { state: "ready", via: "managed", version: null, summary: null },
    signIn: {
      state: "signed_out",
      via: null,
      method: null,
      connectedProviderIds: [],
      accountImport: null,
      connections: SETUP_FIXTURE_CLAUDE_CONNECTIONS,
    },
  }),
  entry({
    pluginId: "codex",
    displayName: "Codex",
    runnable: {
      state: "ready",
      via: "local",
      version: "codex-cli 0.156.1",
      summary: null,
    },
    signIn: {
      state: "signed_in",
      via: "ambient",
      method: "ChatGPT sign-in",
      connectedProviderIds: [],
      accountImport: null,
      connections: [],
    },
  }),
  entry({
    pluginId: "opencode",
    processorId: null,
    displayName: "OpenCode",
    source: "marketplace",
    default: false,
    installed: false,
    enabled: false,
    marketplace: { repoId: "outer", bundleId: "opencode" },
    runnable: { state: "unchecked", via: null, version: null, summary: null },
    signIn: {
      state: "unchecked",
      via: null,
      method: null,
      connectedProviderIds: [],
      accountImport: null,
      connections: [],
    },
  }),
]

const locallyDiscoveredProcessors = (
  localRuntimeIds: ReadonlyArray<string>,
): ReadonlyArray<ProcessorSetupEntry> => {
  const catalog = [
    ...SETUP_FIXTURE_PROCESSORS,
    entry({
      pluginId: "pi",
      displayName: "Pi",
      processorId: null,
      source: "marketplace",
      default: false,
      installed: false,
      enabled: false,
      marketplace: { repoId: "outer", bundleId: "pi" },
    }),
  ]
  return catalog.map((item) => ({
    ...item,
    enabled: false,
    runnable: {
      state: localRuntimeIds.includes(item.pluginId)
        ? "ready"
        : "needs_install",
      via: localRuntimeIds.includes(item.pluginId) ? "local" : null,
      version: null,
      summary: null,
    },
    signIn: {
      state: "unchecked",
      via: null,
      method: null,
      connectedProviderIds: [],
      accountImport:
        (item.pluginId === "opencode" || item.pluginId === "pi") &&
        localRuntimeIds.includes(item.pluginId)
          ? {
              source: item.pluginId,
              label: `${item.displayName} accounts`,
              providerIds: ["fixture"],
            }
          : null,
      connections:
        item.pluginId === "codex"
          ? SETUP_FIXTURE_CODEX_CONNECTIONS
          : item.signIn.connections,
    },
  }))
}

const fixtureModelChoices = [
  {
    choiceId: "claude:sonnet",
    processorId: "claude",
    providerId: null,
    label: "Sonnet 5",
    modelId: "claude-sonnet",
    available: true,
    modelRouteRef: route("claude-sonnet"),
    variants: ["low", "medium", "high"],
  },
  {
    choiceId: "claude:opus",
    processorId: "claude",
    providerId: null,
    label: "Opus 5.5",
    modelId: "claude-opus",
    available: true,
    modelRouteRef: route("claude-opus"),
    variants: ["low", "medium", "high"],
  },
  {
    choiceId: "codex:default",
    processorId: "codex",
    providerId: null,
    label: "gpt-5.6",
    modelId: "gpt-5.6",
    available: true,
    modelRouteRef: route("codex"),
    variants: ["low", "medium", "high", "xhigh"],
  },
]

export const SETUP_FIXTURE_MAIN: SetupMainSpace = Schema.decodeUnknownSync(
  SetupMainSpaceSchema,
)({
  slug: "main",
  name: "Main",
  avatar: null,
  color: "slate",
  agentOrder: [],
  execution: {
    modelScope: "all",
    selectedChoiceId: null,
    owner: "Fixture",
    mayChange: { agent: true },
    processors: [
      {
        processorId: "claude",
        label: "Claude",
        signIn: "signed_in",
        providerSelection: "native",
        providerIds: [],
      },
      {
        processorId: "codex",
        label: "Codex",
        signIn: "signed_in",
        providerSelection: "native",
        providerIds: [],
      },
      {
        processorId: "opencode",
        label: "OpenCode",
        signIn: "signed_in",
        providerSelection: "selectable",
        providerIds: ["openai", "anthropic"],
      },
      {
        processorId: "pi",
        label: "Pi",
        signIn: "signed_in",
        providerSelection: "selectable",
        providerIds: ["openai", "anthropic"],
      },
    ],
    providers: [
      {
        id: "openai",
        name: "OpenAI",
        connected: true,
        credentialType: "api_key",
        methods: [],
        remediation: null,
      },
      {
        id: "anthropic",
        name: "Anthropic",
        connected: true,
        credentialType: "api_key",
        methods: [],
        remediation: null,
      },
    ],
    choices: fixtureModelChoices,
    permissionChoices: [
      ...fixtureModelChoices,
      {
        choiceId: "codex:auto-review",
        processorId: "codex",
        providerId: null,
        label: "Codex Auto Review",
        modelId: "codex-auto-review",
        available: true,
        modelRouteRef: route("codex-auto-review"),
        variants: ["low", "medium", "high", "xhigh", "max"],
      },
    ],
    configured: false,
  },
})

const SETUP_FIXTURE_OUTER_HOME: SetupMainSpace = {
  ...SETUP_FIXTURE_MAIN,
  name: "Otto",
}

const signedOutCodex = (item: ProcessorSetupEntry): ProcessorSetupEntry =>
  item.pluginId === "codex"
    ? {
        ...item,
        signIn: {
          state: "signed_out",
          via: null,
          method: null,
          connectedProviderIds: [],
          accountImport: null,
          connections: SETUP_FIXTURE_CODEX_CONNECTIONS,
        },
      }
    : item

export const makeSetupFixtureLayer = (
  options?: {
    readonly slug?: string
    readonly localRuntimeIds?: ReadonlyArray<string>
    readonly state?: UserSetupState["status"]
    readonly codexSignIn?: "ambient" | "signed_out"
    readonly signInPollDelay?: Duration.Input
    readonly home?: "outer" | "legacy-main"
  },
  saveMain?: (
    main: SetupMainSpace,
  ) => Effect.Effect<void, OuterClientSetupUnavailable>,
): Layer.Layer<OuterClientSetup> =>
  Layer.sync(OuterClientSetup, () => {
    let state: UserSetupState =
      options?.state === "pending"
        ? {
            schemaVersion: USER_SETUP_STATE_SCHEMA_VERSION,
            status: "pending",
            flowVersion: null,
            completedAt: null,
            skippedAt: null,
          }
        : {
            schemaVersion: USER_SETUP_STATE_SCHEMA_VERSION,
            status: "completed",
            flowVersion: 1,
            completedAt: "2026-09-23T00:00:00.000Z",
            skippedAt: null,
          }
    let processors: ReadonlyArray<ProcessorSetupEntry> =
      options?.localRuntimeIds !== undefined
        ? locallyDiscoveredProcessors(options.localRuntimeIds)
        : options?.codexSignIn === "signed_out"
          ? SETUP_FIXTURE_PROCESSORS.map(signedOutCodex)
          : SETUP_FIXTURE_PROCESSORS
    const marketplaceEnabled = options?.state === "pending"
    if (marketplaceEnabled) {
      const known = new Set(processors.map((item) => item.pluginId))
      processors = [
        ...processors,
        ...locallyDiscoveredProcessors([]).filter(
          (item) => !known.has(item.pluginId),
        ),
      ].map((item) => ({ ...item, installed: false, enabled: false }))
    }
    const defaults = ["codex", "claude", "browser", "files"]
    let plugins: SetupPlugins | undefined = marketplaceEnabled
      ? {
          catalog: {
            ...PLUGINS_FIXTURE_CATALOG,
            installed: [],
            categories: [
              { id: "all", label: "All" },
              { id: "agents", label: "Agents" },
              { id: "places", label: "Places" },
              ...PLUGINS_FIXTURE_CATALOG.categories.filter(
                (item) => item.id !== "all",
              ),
            ],
            sections: [
              {
                id: "agents",
                label: "Agents",
                plugins: processors.map((item) => ({
                  id: item.pluginId,
                  name: item.displayName,
                  description:
                    item.description ??
                    `Work with ${item.displayName} in Outer.`,
                  monogram: item.displayName.slice(0, 2),
                  categories: ["agents"],
                  attachmentTarget: "space",
                })),
              },
              ...PLUGINS_FIXTURE_CATALOG.sections.map((section) => ({
                ...section,
                plugins: section.plugins.map((plugin) => ({
                  ...plugin,
                  attachmentTarget: "space" as const,
                })),
              })),
              {
                id: "places",
                label: "Places",
                plugins: [
                  {
                    id: "docker",
                    name: "Docker",
                    description: "Container places for your machines.",
                    monogram: "D",
                    color: "sky",
                    categories: ["places"],
                    attachmentTarget: "computer",
                  },
                  {
                    id: "apple-virtualization",
                    name: "Apple Virtualization",
                    description: "Linux virtual machines on your Mac.",
                    monogram: "VM",
                    color: "slate",
                    categories: ["places"],
                    attachmentTarget: "computer",
                  },
                ],
              },
            ],
          },
          defaults,
          selected: defaults,
          downloading: [],
          started: false,
        }
      : undefined
    const downloadDeadlines = new Map<string, number>()
    const packDeadlines = new Map<string, number>()
    const packRunnable = (
      pluginId: string,
      now: number,
    ): ProcessorSetupEntry["runnable"] => {
      const packId = SETUP_FIXTURE_RUNTIME_PACKS.get(pluginId)
      const deadline = packDeadlines.get(pluginId)
      if (packId === undefined || deadline === undefined || now >= deadline)
        return {
          state: "ready",
          via: packId === undefined ? "local" : "managed",
          version: null,
          summary: null,
        }
      const done = 1 - (deadline - now) / SETUP_FIXTURE_RUNTIME_PACK_MS
      return {
        state: "acquiring",
        via: "managed",
        version: null,
        summary: null,
        download: {
          packId,
          entrypoint: pluginId,
          phase: done < 0.85 ? "downloading" : "verifying",
          receivedBytes: Math.round(done * SETUP_FIXTURE_RUNTIME_PACK_BYTES),
          expectedBytes: SETUP_FIXTURE_RUNTIME_PACK_BYTES,
        },
      }
    }
    const finishDownloads = (now: number) => {
      processors = processors.map((item) =>
        packDeadlines.has(item.pluginId) && item.runnable.state === "acquiring"
          ? { ...item, runnable: packRunnable(item.pluginId, now) }
          : item,
      )
      if (!plugins) return
      const finished = plugins.downloading.filter(
        (id) => now >= (downloadDeadlines.get(id) ?? Infinity),
      )
      plugins = {
        ...plugins,
        installationProgress: plugins.downloading
          .filter((id) => !finished.includes(id))
          .map((pluginId) => {
            const remaining =
              (downloadDeadlines.get(pluginId) ?? Infinity) - now
            const phase =
              remaining > 500
                ? "queued"
                : remaining > 375
                  ? "preparing"
                  : remaining > 250
                    ? "verifying"
                    : remaining > 125
                      ? "copying"
                      : "configuring"
            return {
              pluginId,
              installingPluginId:
                phase === "queued" || phase === "configuring"
                  ? undefined
                  : pluginId,
              phase,
              prepared: phase === "configuring",
            }
          }),
      }
      if (finished.length === 0) return
      plugins = {
        ...plugins,
        downloading: plugins.downloading.filter((id) => !finished.includes(id)),
        catalog: {
          ...plugins.catalog,
          installed: [...plugins.catalog.installed, ...finished],
        },
      }
      for (const id of finished)
        if (SETUP_FIXTURE_RUNTIME_PACKS.has(id))
          packDeadlines.set(id, now + SETUP_FIXTURE_RUNTIME_PACK_MS)
      processors = processors.map((item) =>
        finished.includes(item.pluginId)
          ? {
              ...item,
              installed: true,
              runnable: packRunnable(item.pluginId, now),
              signIn: {
                ...item.signIn,
                state:
                  item.signIn.state === "unchecked"
                    ? item.signIn.accountImport
                      ? "accounts_found"
                      : "signed_out"
                    : item.signIn.state,
              },
            }
          : item,
      )
    }
    let signInPolls = 0
    let signInStarts = 0
    let main = {
      ...(options?.home === "outer"
        ? SETUP_FIXTURE_OUTER_HOME
        : SETUP_FIXTURE_MAIN),
      ...(options?.slug ? { slug: options.slug } : {}),
    }
    const subscribers = new Set<
      ResourceObserverPublisher<typeof SetupGateStateSchema.Encoded>
    >()
    const snapshot = (
      imported: SetupProcessorsSnapshot["imported"] = null,
    ): SetupProcessorsSnapshot => ({
      status: {
        schemaVersion: PROCESSOR_SETUP_STATUS_SCHEMA_VERSION,
        host: "local",
        processors,
      },
      imported,
      ...(plugins
        ? {
            plugins: {
              ...plugins,
              installing: plugins.downloading.slice(0, 1),
            },
          }
        : {}),
    })
    const update = (
      pluginId: string,
      change: (item: ProcessorSetupEntry) => ProcessorSetupEntry,
    ) =>
      Effect.suspend(() => {
        if (!processors.some((item) => item.pluginId === pluginId))
          return Effect.fail(setupUnavailable("not-found"))
        processors = processors.map((item) =>
          item.pluginId === pluginId ? change(item) : item,
        )
        return Effect.succeed(snapshot())
      })
    const service: OuterClientSetupService = {
      observeState: ({ publish }) =>
        Effect.gen(function* () {
          yield* publish.initial(state)
          yield* publish.drain
          subscribers.add(publish)
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              subscribers.delete(publish)
            }),
          )
          yield* Effect.never
        }),
      updateState: (command) =>
        Effect.gen(function* () {
          if (command.kind === "complete" && saveMain) yield* saveMain(main)
          state =
            command.kind === "reset"
              ? {
                  schemaVersion: USER_SETUP_STATE_SCHEMA_VERSION,
                  status: "pending",
                  flowVersion: null,
                  completedAt: null,
                  skippedAt: null,
                }
              : {
                  schemaVersion: USER_SETUP_STATE_SCHEMA_VERSION,
                  status: command.kind === "complete" ? "completed" : "skipped",
                  flowVersion: command.flowVersion,
                  completedAt:
                    command.kind === "complete"
                      ? "2026-09-23T00:00:00.000Z"
                      : null,
                  skippedAt:
                    command.kind === "skip" ? "2026-09-23T00:00:00.000Z" : null,
                }
          yield* Effect.forEach(
            Array.from(subscribers),
            (subscriber) => subscriber.live(state),
            { discard: true },
          )
          return state
        }),
      processorChanges: Effect.gen(function* () {
        const changes = yield* Queue.dropping<void>(1)
        yield* Effect.forkScoped(
          Effect.forever(
            Effect.sleep("250 millis").pipe(
              Effect.andThen(
                Effect.sync(() => {
                  if (
                    (plugins?.downloading.length ?? 0) > 0 ||
                    processors.some(
                      (item) => item.runnable.state === "acquiring",
                    )
                  )
                    Queue.offerUnsafe(changes, undefined)
                }),
              ),
            ),
          ),
        )
        return changes
      }),
      processors: (command) => {
        switch (command.kind) {
          case "processors":
          case "refresh_marketplaces":
            return Effect.gen(function* () {
              finishDownloads(yield* Clock.currentTimeMillis)
              return snapshot()
            })
          case "download_plugins":
            return Effect.gen(function* () {
              if (!plugins)
                return yield* Effect.fail(setupUnavailable("request-refused"))
              const catalog = plugins.catalog
              const known = new Set(
                catalog.sections.flatMap((section) =>
                  section.plugins.map((item) => item.id),
                ),
              )
              const selected = [...new Set(command.pluginIds)]
              if (selected.some((id) => !known.has(id)))
                return yield* Effect.fail(setupUnavailable("not-found"))
              const now = yield* Clock.currentTimeMillis
              finishDownloads(now)
              const downloading = selected.filter(
                (id) => !plugins?.catalog.installed.includes(id),
              )
              downloading.forEach((id, index) => {
                if (!downloadDeadlines.has(id))
                  downloadDeadlines.set(id, now + 500 + index * 250)
              })
              plugins = { ...plugins, selected, downloading, started: true }
              finishDownloads(now)
              processors = processors.map((item) => ({
                ...item,
                enabled: selected.includes(item.pluginId),
                processorId: selected.includes(item.pluginId)
                  ? (item.processorId ?? item.pluginId)
                  : item.processorId,
                runnable: downloading.includes(item.pluginId)
                  ? {
                      state: "acquiring",
                      via: null,
                      version: null,
                      summary: null,
                    }
                  : item.runnable,
              }))
              return snapshot()
            })
          case "import_accounts": {
            const target = processors.find(
              (item) => item.signIn.accountImport?.source === command.source,
            )
            const importedProviderIds =
              target?.signIn.accountImport?.providerIds ?? []
            if (!target) return Effect.fail(setupUnavailable("not-found"))
            processors = processors.map((item) =>
              item === target
                ? {
                    ...item,
                    signIn: {
                      ...item.signIn,
                      state: "signed_in",
                      via: "custody",
                      method: null,
                      connectedProviderIds: [...importedProviderIds],
                      accountImport: null,
                    },
                  }
                : item,
            )
            return Effect.succeed(
              snapshot({
                importedProviderIds: [...importedProviderIds],
                skipped: [],
              }),
            )
          }
          case "set_plugin_enabled":
            return update(command.pluginId, (item) => ({
              ...item,
              enabled: command.enabled,
            }))
          case "install_plugin":
            return update(command.pluginId, (item) => ({
              ...item,
              processorId: item.processorId ?? item.pluginId,
              installed: true,
              enabled: true,
              runnable: {
                state: "ready",
                via: "local",
                version: null,
                summary: null,
              },
              signIn: {
                ...item.signIn,
                state: item.signIn.accountImport
                  ? "accounts_found"
                  : "signed_out",
                via: null,
              },
            }))
          case "retry_download":
            return update(command.pluginId, (item) => ({
              ...item,
              runnable: {
                state: "acquiring",
                via: "managed",
                version: null,
                summary: null,
              },
            }))
          case "connect_token":
          case "connect_api_key": {
            const valid =
              command.kind === "connect_token"
                ? Schema.is(ProviderAuthTokenSchema)(
                    normalizeProviderAuthToken(command.token),
                  )
                : command.apiKey.trim().length > 0
            const target = processors.find((item) =>
              item.signIn.connections.some(
                (connection) => connection.providerId === command.providerId,
              ),
            )
            if (!target || !valid)
              return Effect.fail(setupUnavailable("request-refused"))
            return update(target.pluginId, (item) => ({
              ...item,
              signIn: {
                ...item.signIn,
                state: "signed_in",
                via: "custody",
                method: null,
                connectedProviderIds: [command.providerId],
              },
            }))
          }
          default:
            return Effect.die(command satisfies never)
        }
      },
      signIn: (command) =>
        Effect.gen(function* () {
          const target = processors.find((item) =>
            item.signIn.connections.some(
              (connection) =>
                connection.providerId === command.providerId &&
                connection.method === "device_code",
            ),
          )
          if (!target) return yield* Effect.fail(setupUnavailable("not-found"))
          if (command.kind === "cancel_sign_in")
            return { providerId: command.providerId, step: null }
          if (command.kind === "start_sign_in") {
            signInPolls = 0
            signInStarts += 1
          }
          const authorize = {
            state: "authorize" as const,
            loginId: `fixture-device-login-${signInStarts}`,
            url: "https://auth.openai.com/codex/device",
            instructions: `Enter code ${SETUP_FIXTURE_DEVICE_CODE} to finish sign-in. The code expires in 15 minutes.`,
            deviceCode: SETUP_FIXTURE_DEVICE_CODE,
            codeInput: false,
          }
          if (command.kind === "start_sign_in")
            return { providerId: command.providerId, step: authorize }
          yield* Effect.sleep(options?.signInPollDelay ?? "3 seconds")
          signInPolls += 1
          if (signInPolls < SETUP_FIXTURE_DEVICE_CODE_POLLS)
            return { providerId: command.providerId, step: authorize }
          const refreshed = yield* update(target.pluginId, (item) => ({
            ...item,
            signIn: {
              ...item.signIn,
              state: "signed_in",
              via: "custody",
              method: null,
              connectedProviderIds: [command.providerId],
            },
          }))
          return {
            providerId: command.providerId,
            step: { state: "success" as const },
            processors: refreshed,
          }
        }),
      main: (command) =>
        Effect.gen(function* () {
          if (command.kind === "set_main_plugins") {
            finishDownloads(yield* Clock.currentTimeMillis)
            const available = new Set(
              plugins?.catalog.sections.flatMap((section) =>
                section.plugins
                  .filter(
                    (plugin) =>
                      plugin.attachmentTarget === "space" &&
                      plugins?.catalog.installed.includes(plugin.id) === true,
                  )
                  .map((plugin) => plugin.id),
              ) ?? [],
            )
            const selected = [...new Set(command.pluginIds)]
            if (
              command.slug !== main.slug ||
              selected.length !== command.pluginIds.length ||
              selected.some((id) => !available.has(id))
            )
              return yield* Effect.fail(
                setupUnavailable(
                  "request-refused",
                  "Choose only plugins available to this bot.",
                ),
              )
            main = {
              ...main,
              pluginIds: selected,
              agentOrder: main.agentOrder?.filter((entry) =>
                processors.some(
                  (processor) =>
                    processor.processorId === entry.processorId &&
                    selected.includes(processor.pluginId),
                ),
              ),
            }
          }
          if (command.kind === "set_main_agent_order") {
            const enabled = processors.filter(
              (item) =>
                item.enabled &&
                (main.pluginIds === undefined ||
                  main.pluginIds.includes(item.pluginId)) &&
                (item.installed ||
                  plugins?.selected.includes(item.pluginId) === true),
            )
            const unique = new Set(
              command.order.map((item) => item.processorId),
            )
            const valid = command.order.every((item) => {
              const processor = main.execution?.processors.find(
                (entry) => entry.processorId === item.processorId,
              )
              const providers =
                processor?.providerSelection === "selectable"
                  ? processor.providerIds
                  : []
              return (
                enabled.some(
                  (entry) => entry.processorId === item.processorId,
                ) &&
                item.providerIds.length === providers.length &&
                new Set(item.providerIds).size === item.providerIds.length &&
                item.providerIds.every((id) => providers.includes(id))
              )
            })
            if (
              command.slug !== main.slug ||
              !valid ||
              unique.size !== command.order.length ||
              unique.size !== enabled.length
            )
              return yield* Effect.fail(
                setupUnavailable(
                  "request-refused",
                  "Order each selected agent and its available providers once.",
                ),
              )
            main = { ...main, agentOrder: command.order }
          }
          if (command.kind === "save_main") {
            const next = {
              ...main,
              name: command.patch?.displayName ?? main.name,
              avatar:
                command.patch?.spaceAvatar === undefined
                  ? main.avatar
                  : command.patch.spaceAvatar,
              color:
                command.patch?.spaceColor === undefined
                  ? main.color
                  : command.patch.spaceColor,
            }
            if (saveMain) yield* saveMain(next)
            main = next
          }
          if (command.kind === "set_main_defaults" && main.execution)
            main = {
              ...main,
              execution: {
                ...main.execution,
                defaults: command.defaults,
                configured: true,
              },
            }
          return main
        }),
    }
    return service
  })
