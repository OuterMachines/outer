import { GatewayProviderAuthProviderSchema } from "@outer/gate/contracts/users-auth"
import type { ProcessorSetupImportCommand } from "@outer/gate/contracts/processor-setup"
import { Schema } from "effect"

export type OnboardingProvider = typeof GatewayProviderAuthProviderSchema.Type
export type OnboardingConnection = NonNullable<
  OnboardingProvider["accounts"]
>[number]
type OnboardingAccountChoice = {
  readonly id: string
  readonly label: string
  readonly detail: string
  readonly pluginIds: ReadonlyArray<string>
  readonly kind: "import" | "provider"
  readonly providerId?: string
  readonly agentId?: string
  readonly command?: ProcessorSetupImportCommand
}

const provider = (
  id: string,
  name: string,
  pluginId: string,
  method: "api_key" | "oauth" | "token" = "api_key",
): OnboardingProvider =>
  Schema.decodeUnknownSync(GatewayProviderAuthProviderSchema)({
    id,
    name,
    sourcePlugin: { id: pluginId, name: pluginId },
    accounts: [],
    connected: false,
    credentialType: null,
    methods: [
      {
        type: method,
        label:
          method === "token"
            ? "Claude setup token"
            : method === "oauth"
              ? "Sign in"
              : "API key",
        ...(method === "token"
          ? {
              instructions:
                "Run `claude setup-token` in Terminal, then paste the token here.",
            }
          : {}),
      },
    ],
    remediation: null,
  })

export const ONBOARDING_PROVIDERS = [
  provider("openai", "OpenAI", "openai"),
  provider("openai-codex", "ChatGPT", "openai", "oauth"),
  provider("anthropic", "Anthropic", "anthropic"),
  provider("claude-code", "Claude Code", "anthropic", "token"),
  provider("google", "Google AI Studio", "pi"),
  provider("google-vertex", "Google Vertex AI", "pi"),
  provider("openrouter", "OpenRouter", "pi"),
  provider("xai", "xAI", "pi"),
]

export const ONBOARDING_IMPORT_CHOICES: ReadonlyArray<OnboardingAccountChoice> =
  [
    {
      id: "import:codex",
      kind: "import",
      agentId: "codex",
      command: { source: "codex" },
      label: "Import from Codex",
      detail: "Check this machine after installation",
      pluginIds: ["codex", "openai"],
    },
    {
      id: "import:pi",
      kind: "import",
      agentId: "pi",
      command: { source: "pi" },
      label: "Import from Pi",
      detail: "Check this machine after installation",
      pluginIds: ["pi"],
    },
  ]

export function onboardingFixtureConnection(
  providerId: string,
  index: number,
): OnboardingConnection {
  return {
    connectionId: `fixture:${providerId}:${index}`,
    accountId: `fixture-account:${providerId}:${index}`,
    accountProviderId:
      providerId === "openai-codex"
        ? "openai"
        : providerId === "claude-code"
          ? "anthropic"
          : providerId,
    providerId,
    methodId: ["openai-codex", "claude-code"].includes(providerId)
      ? "oauth"
      : "api_key",
    credentialType: ["openai-codex", "claude-code"].includes(providerId)
      ? "oauth"
      : "api_key",
    connected: true,
    selectedBy: [],
    reconnectRequired: false,
  }
}

export function onboardingFixtureImports(
  source: string,
): ReadonlyArray<OnboardingConnection> {
  if (source === "pi")
    return ["google", "google-vertex", "openrouter", "xai"].flatMap((id) => [
      onboardingFixtureConnection(id, 1),
      onboardingFixtureConnection(id, 2),
    ])
  if (source === "codex")
    return [onboardingFixtureConnection("openai-codex", 1)]
  return []
}

export function mergeOnboardingConnections(
  current: ReadonlyArray<OnboardingConnection>,
  incoming: ReadonlyArray<OnboardingConnection>,
): ReadonlyArray<OnboardingConnection> {
  return [
    ...new Map(
      [...current, ...incoming].map((entry) => [entry.connectionId, entry]),
    ).values(),
  ]
}

export function reconcileOnboardingPlugins(
  current: ReadonlyArray<string>,
  previousRequired: ReadonlyArray<string>,
  nextRequired: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [
    ...new Set([
      ...current.filter((id) => !previousRequired.includes(id)),
      ...nextRequired,
    ]),
  ]
}
