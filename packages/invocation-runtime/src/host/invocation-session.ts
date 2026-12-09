import type { RunnerModel } from "@outer/invocation-runtime-protocol"
import type {
  ProcessorModelTransportCloseInput,
  ProcessorModelTransportEvent,
  ProcessorModelTransportMutationResult,
  ProcessorModelTransportOpenInput,
  ProcessorModelTransportOpenOptions,
  ProcessorModelTransportOpenResult,
  ProcessorModelTransportSendInput,
  ProcessorToolAccessHint,
  ProcessorToolDefinition,
} from "@outer/processor"
import type { SandboxRunInput } from "@outer/services/sandbox"
import { Schema } from "effect"

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type UnknownRecord = Schema.Schema.Type<typeof UnknownRecordSchema>
type BoundaryValue = Schema.Schema.Type<typeof Schema.Unknown>

export interface AttemptToolDefinition {
  name: string
  label?: string
  description?: string
  parameters?: UnknownRecord
  execute?: (...input: any[]) => BoundaryValue
  outerAccessHints?: ProcessorToolAccessHint[]
  outerEffects?: ProcessorToolDefinition["effects"]
  outerPreflight?: ProcessorToolDefinition["preflight"]
}

export interface AttemptModelTransportHost {
  readonly open: (
    input: ProcessorModelTransportOpenInput & {
      readonly llm?: { readonly harness: string; readonly model: string }
    },
    onEvent: (event: ProcessorModelTransportEvent) => void | Promise<void>,
    options?: ProcessorModelTransportOpenOptions,
  ) => Promise<ProcessorModelTransportOpenResult>
  readonly send: (
    input: ProcessorModelTransportSendInput,
  ) => Promise<ProcessorModelTransportMutationResult>
  readonly halfClose: (
    streamId: string,
  ) => Promise<ProcessorModelTransportMutationResult>
  readonly close: (
    input: ProcessorModelTransportCloseInput,
  ) => Promise<ProcessorModelTransportMutationResult>
}

export interface AttemptModelRegistry {
  readonly find: (
    providerID: string,
    modelID: string,
  ) => RunnerModel | undefined
  readonly getAvailable: () => RunnerModel[]
}

function modelMetadataKey(input: { providerID: string; modelID: string }) {
  return `${input.providerID.trim().toLowerCase()}/${input.modelID.trim()}`
}

function runnerModelFromDescriptor(input: {
  providerID: string
  modelID: string
  modelProviderMetadata?: SandboxRunInput["modelProviderMetadata"]
}): RunnerModel {
  const metadata = input.modelProviderMetadata?.find(
    (candidate) => modelMetadataKey(candidate) === modelMetadataKey(input),
  )
  const model: RunnerModel & {
    speedTiers?: string[]
    speedTierMappings?: Record<string, string>
  } = {
    provider: input.providerID.trim().toLowerCase(),
    id: input.modelID.trim(),
    input: metadata?.input ?? ["text"],
  }
  if (metadata?.speedTiers) model.speedTiers = metadata.speedTiers
  if (metadata?.speedTierMappings) {
    model.speedTierMappings = metadata.speedTierMappings
  }
  return model
}

export function createAttemptModelRegistry(
  sandboxInput: SandboxRunInput,
): AttemptModelRegistry {
  const models = new Map<string, RunnerModel>()
  const register = (descriptor: { providerID: string; modelID: string }) => {
    const model = runnerModelFromDescriptor({
      ...descriptor,
      modelProviderMetadata: sandboxInput.modelProviderMetadata,
    })
    models.set(
      modelMetadataKey({ providerID: model.provider, modelID: model.id }),
      model,
    )
  }
  const activeModel = sandboxInput.threadPrompt?.model
  if (activeModel) register(activeModel)
  for (const metadata of sandboxInput.modelProviderMetadata ?? [])
    register(metadata)
  return {
    find: (providerID, modelID) =>
      models.get(modelMetadataKey({ providerID, modelID })),
    getAvailable: () => [...models.values()],
  }
}
