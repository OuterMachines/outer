import type { SpaceRules } from "@outer/gate"
import type {
  AdvertisedCallable,
  CallableSourceRef,
  SpaceCallableAdmissionPolicy,
} from "@outer/gate/contracts/callable-admission"

export function explicitlyActivatedPreparedCallableInventory(input: {
  readonly declaration: Pick<SpaceRules, "runtime" | "policies">
  readonly policy: SpaceCallableAdmissionPolicy
  readonly inventory: {
    readonly sources: ReadonlyArray<CallableSourceRef>
    readonly advertised: ReadonlyArray<AdvertisedCallable>
  }
}) {
  const selected = new Set(
    input.policy.seededSources.map(
      (source) => `${source.group}:${source.sourceId}`,
    ),
  )
  const processors = new Set(input.declaration.runtime?.processors ?? [])
  if (input.declaration.runtime?.processorId)
    processors.add(input.declaration.runtime.processorId)
  const spaceDefault = input.declaration.policies.executionDefaults?.default
  if (spaceDefault) processors.add(spaceDefault.processorId)
  for (const processorId of processors) {
    selected.add(`processor_authored:${processorId}`)
    selected.add(`processor_native:${processorId}`)
  }
  const includes = (source: CallableSourceRef) =>
    selected.has(`${source.group}:${source.sourceId}`)
  return {
    sources: input.inventory.sources.filter(includes),
    advertised: input.inventory.advertised.filter((entry) =>
      includes(entry.source),
    ),
  }
}
