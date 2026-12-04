import { Schema } from "effect"
import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"

const voiceOption = (id: string, label: string, providerId: string) => ({
  id,
  label,
  providerId,
  execution: Schema.decodeUnknownSync(ExecutionSelectionTupleSchema)({
    processorId: "openai-voice",
    modelRouteRef: {
      kind: "model_route",
      accessProviderId: "openai-voice",
      routeId: id,
    },
    reasoning: { kind: "omit" },
    speed: { kind: "standard" },
  }),
})

const voiceOptions = [
  voiceOption("gpt-live-1-codex", "GPT Live · ChatGPT login", "openai-codex"),
  voiceOption("gpt-live-1", "GPT Live · OpenAI API key", "openai"),
]

export function availableOnboardingVoiceModels(
  plugins: ReadonlyArray<string>,
  accounts: ReadonlyArray<{
    readonly providerId: string
    readonly connected: boolean
  }>,
) {
  return plugins.includes("openai")
    ? voiceOptions.filter((option) =>
        accounts.some(
          (account) =>
            account.connected && account.providerId === option.providerId,
        ),
      )
    : []
}

export function resolveOnboardingVoiceModel(
  options: ReadonlyArray<{ readonly id: string; readonly available?: boolean }>,
  selected: string | null | undefined,
) {
  return selected === undefined
    ? (options.find((option) => option.available !== false)?.id ?? null)
    : options.some((option) => option.id === selected)
      ? selected
      : null
}
