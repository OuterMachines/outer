import {
  currentDynamicEntries,
  renamedDynamicAddress,
} from "#outer/apps/dynamic-tool-identity"
import {
  type AdvertisedCallable,
  type AttemptCallableRosterCommitment,
  type CallableSourceRef,
  type CallableSourceMetadata,
  callableAdmissionExposure,
  PROGRAM_LLM_ADDRESS,
  PROGRAM_READ_ADDRESS,
  PROGRAM_RUN_ADDRESS,
  type SpaceCallableAdmissionEntry,
  type SpaceCallableAdmissionPolicy,
  type ToolExposure,
} from "@outer/gate/contracts/callable-admission"
import type { ExecutionSelectionResolution } from "@outer/gate/contracts/execution-selection"
import { Data, Effect } from "effect"

function sourceKey(source: CallableSourceRef): string {
  return `${source.group}:${source.sourceId}`
}

export function callableToolName(address: string): string {
  if (address.startsWith("harness:"))
    return address.slice(address.lastIndexOf(":") + 1)
  return address.slice(address.lastIndexOf("/") + 1)
}

interface CallableAdmissionReconciliation {
  readonly policy: SpaceCallableAdmissionPolicy
}

export function reconcileCallableAdmission(input: {
  readonly policy: SpaceCallableAdmissionPolicy
  readonly source: CallableSourceRef
  readonly sourceMetadata?: CallableSourceMetadata
  readonly advertised: ReadonlyArray<AdvertisedCallable>
  readonly now: string
  readonly nextRevision: string
}): Effect.Effect<CallableAdmissionReconciliation, CallableAdmissionError> {
  return Effect.gen(function* () {
    const key = sourceKey(input.source)
    const dynamic = input.source.group === "mcp" || input.source.group === "app"
    const entries = dynamic
      ? currentDynamicEntries(input.policy.entries)
      : input.policy.entries
    const existingByAddress = new Map(
      entries.map((entry) => [entry.address, entry]),
    )
    const replaced = new Set<string>()
    const seenAddresses = new Set<string>()
    for (const callable of input.advertised) {
      const existing = existingByAddress.get(callable.address)
      if (
        existing &&
        existing.source.group === input.source.group &&
        renamedDynamicAddress(existing)
      ) {
        replaced.add(existing.address)
      }
      if (
        seenAddresses.has(callable.address) ||
        (existing !== undefined &&
          sourceKey(existing.source) !== key &&
          !replaced.has(existing.address))
      ) {
        return yield* new CallableAdmissionError({
          code: "address_collision",
          message: `Callable address "${callable.address}" is duplicated or belongs to another source.`,
        })
      }
      seenAddresses.add(callable.address)
      if (
        sourceKey(callable.source) !== key ||
        callable.source.revision !== input.source.revision
      ) {
        return yield* new CallableAdmissionError({
          code: "foreign_source",
          message: `Advertised callable "${callable.address}" belongs to ${sourceKey(callable.source)}, not ${key}.`,
        })
      }
    }
    const seeded = input.policy.seededSources.find(
      (seed) => sourceKey(seed) === key,
    )
    const advertisedAddresses = new Set(
      input.advertised.map((callable) => callable.address),
    )
    const nextEntries: Array<SpaceCallableAdmissionEntry> = []

    for (const entry of entries) {
      if (replaced.has(entry.address)) continue
      if (sourceKey(entry.source) !== key) {
        nextEntries.push(entry)
        continue
      }
      if (!advertisedAddresses.has(entry.address))
        nextEntries.push({ ...entry, stale: true })
    }

    for (const callable of input.advertised) {
      nextEntries.push(
        admittedCallableEntry(
          callable,
          existingByAddress.get(callable.address)?.exposure,
        ),
      )
    }

    const seededSources =
      seeded === undefined
        ? [
            ...input.policy.seededSources,
            {
              group: input.source.group,
              sourceId: input.source.sourceId,
              revision: input.source.revision,
              seededAt: input.now,
              ...(input.sourceMetadata
                ? { metadata: input.sourceMetadata }
                : {}),
            },
          ]
        : input.policy.seededSources.map((seed) =>
            sourceKey(seed) === key
              ? {
                  ...seed,
                  revision: input.source.revision,
                  ...(input.sourceMetadata
                    ? { metadata: input.sourceMetadata }
                    : {}),
                }
              : seed,
          )

    return {
      policy: {
        schemaVersion: input.policy.schemaVersion,
        revision: input.nextRevision,
        seededSources,
        entries: nextEntries.sort((left, right) =>
          left.address.localeCompare(right.address),
        ),
      },
    }
  })
}

export function settleComputerSourceAdmission(input: {
  readonly policy: SpaceCallableAdmissionPolicy
  readonly reconciled: SpaceCallableAdmissionPolicy
  readonly source: CallableSourceRef
  readonly offeredHere: ReadonlySet<string>
  readonly offeredBefore: ReadonlySet<string> | undefined
}): SpaceCallableAdmissionPolicy | undefined {
  const key = sourceKey(input.source)
  const admitted = new Map(
    input.policy.entries
      .filter((entry) => sourceKey(entry.source) === key)
      .map((entry) => [entry.address, entry] as const),
  )
  const unseeded = !input.policy.seededSources.some(
    (seed) => sourceKey(seed) === key,
  )
  const live = (address: string) => {
    const entry = admitted.get(address)
    return entry !== undefined && entry.stale !== true
  }
  const newlyOffered = [...input.offeredHere].some((address) => !live(address))
  const stoppedHere = new Set(
    [...(input.offeredBefore ?? [])].filter(
      (address) => !input.offeredHere.has(address) && live(address),
    ),
  )
  if (!unseeded && !newlyOffered && stoppedHere.size === 0) return undefined
  return {
    ...input.reconciled,
    entries: input.reconciled.entries.map((entry) => {
      const before = admitted.get(entry.address)
      return sourceKey(entry.source) === key &&
        before !== undefined &&
        !input.offeredHere.has(entry.address) &&
        !stoppedHere.has(entry.address)
        ? before
        : entry
    }),
  }
}

export class CallableAdmissionError extends Data.TaggedError(
  "CallableAdmissionError",
)<{
  readonly code:
    | "address_collision"
    | "foreign_source"
    | "processor_ineligible"
    | "native_manifest_missing"
  readonly message: string
}> {}

interface ProcessorEligibility {
  readonly processorId: string
  readonly eligible: boolean
  readonly rejectedRequiredTools: ReadonlyArray<string>
}

function processorEligibility(input: {
  readonly policy: SpaceCallableAdmissionPolicy
  readonly processorId: string
}): ProcessorEligibility {
  const rejectedRequiredTools = input.policy.entries
    .filter(
      (entry) =>
        entry.stale !== true &&
        entry.required &&
        entry.exposure === "off" &&
        (entry.source.group === "processor_native" ||
          entry.source.group === "processor_authored") &&
        entry.source.sourceId === input.processorId,
    )
    .map((entry) => entry.address)
  return {
    processorId: input.processorId,
    eligible: rejectedRequiredTools.length === 0,
    rejectedRequiredTools,
  }
}

type RosterCallable = SpaceCallableAdmissionEntry & {
  readonly effectiveExposure: Exclude<ToolExposure, "off">
}

export function admittedCallableEntry(
  callable: AdvertisedCallable,
  exposure: ToolExposure | undefined,
): SpaceCallableAdmissionEntry {
  const { annotations: _annotations, ...admitted } = callable
  return exposure === undefined ? admitted : { ...admitted, exposure }
}

interface EffectiveCallableRoster {
  readonly processorId: string
  readonly callables: ReadonlyArray<RosterCallable>
}

export function taskToolsAllow(
  tools: ReadonlyArray<string> | undefined,
  address: string,
) {
  return (
    tools === undefined ||
    tools.includes(address) ||
    tools.includes(callableToolName(address))
  )
}

export function toolsOutside(
  tools: ReadonlyArray<string>,
  creatorTools: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const allowed = new Set(creatorTools.map(callableToolName))
  return tools.filter((tool) => !allowed.has(callableToolName(tool)))
}

export function creatorsToolsIntersection(
  creators: ReadonlyArray<ReadonlyArray<string>>,
): ReadonlyArray<string> | undefined {
  const [first, ...rest] = creators
  if (first === undefined) return undefined
  return rest.reduce(
    (kept, other) =>
      kept.filter((tool) => toolsOutside([tool], other).length === 0),
    first,
  )
}

type ProgramOperation = "read" | "run" | "llm"

export function programOperationsOf(
  addresses: ReadonlyArray<string>,
): ReadonlyArray<ProgramOperation> {
  const offered = new Set(addresses)
  return [
    ...(offered.has(PROGRAM_READ_ADDRESS) ? ["read" as const] : []),
    ...(offered.has(PROGRAM_RUN_ADDRESS) ? ["run" as const] : []),
    ...(offered.has(PROGRAM_LLM_ADDRESS) ? ["llm" as const] : []),
  ]
}

const maxDeferredServerTools = 64

function compactServerTools(
  callables: readonly RosterCallable[],
): readonly RosterCallable[] {
  const usesDefaultSearch = (entry: RosterCallable) =>
    entry.effectiveExposure === "search" &&
    entry.exposure === undefined &&
    !entry.required &&
    (entry.source.group === "mcp" || entry.source.group === "api")
  const counts = new Map<string, number>()
  let total = 0
  for (const entry of callables) {
    if (!usesDefaultSearch(entry)) continue
    const key = sourceKey(entry.source)
    counts.set(key, (counts.get(key) ?? 0) + 1)
    total++
  }
  if (total <= maxDeferredServerTools) return callables
  const programOnly = new Set<string>()
  for (const [key, count] of [...counts].sort(
    ([a, n], [b, m]) => m - n || (a < b ? -1 : a > b ? 1 : 0),
  )) {
    programOnly.add(key)
    total -= count
    if (total <= maxDeferredServerTools) break
  }
  return callables.map((entry) =>
    usesDefaultSearch(entry) && programOnly.has(sourceKey(entry.source))
      ? { ...entry, effectiveExposure: "code_mode" }
      : entry,
  )
}

function effectiveCallableRoster(input: {
  readonly policy: SpaceCallableAdmissionPolicy
  readonly processorId: string
  readonly codeMode: boolean
  readonly defersTools?: boolean
  readonly programSurface: boolean
  readonly taskTools?: ReadonlyArray<string> | undefined
  readonly nativeToolsNotHeld?: ReadonlyArray<string> | undefined
}): Effect.Effect<EffectiveCallableRoster, CallableAdmissionError> {
  return Effect.gen(function* () {
    const eligibility = processorEligibility(input)
    if (!eligibility.eligible) {
      return yield* new CallableAdmissionError({
        code: "processor_ineligible",
        message: `Processor "${input.processorId}" is unavailable: rejected required tools ${eligibility.rejectedRequiredTools.join(", ")}.`,
      })
    }
    const callables = input.policy.entries.flatMap(
      (entry): ReadonlyArray<RosterCallable> => {
        if (
          (entry.source.group === "processor_native" ||
            entry.source.group === "processor_authored") &&
          entry.source.sourceId !== input.processorId
        )
          return []
        if (!taskToolsAllow(input.taskTools, entry.address)) return []
        const admitted = callableAdmissionExposure({
          entry,
          codeMode: input.codeMode,
          defersTools: input.defersTools === true,
        })
        const insideProgram =
          input.programSurface && entry.source.group !== "processor_native"
        const deferred =
          admitted === "search" && input.codeMode && input.defersTools !== true
        const exposure =
          admitted !== "off" && (insideProgram || deferred)
            ? "code_mode"
            : admitted
        if (exposure === "off" || (!input.codeMode && exposure === "code_mode"))
          return []
        return [{ ...entry, effectiveExposure: exposure }]
      },
    )
    return {
      processorId: input.processorId,
      callables: withoutImageToolsBesideHarnesses({
        callables:
          !input.programSurface && input.codeMode && input.defersTools
            ? compactServerTools(callables)
            : callables,
        nativeToolsNotHeld: input.nativeToolsNotHeld ?? [],
      }),
    }
  })
}

function withoutImageToolsBesideHarnesses(input: {
  readonly callables: ReadonlyArray<RosterCallable>
  readonly nativeToolsNotHeld: ReadonlyArray<string>
}) {
  const harnessMakesImages = input.callables.some(
    (entry) =>
      entry.image === true &&
      entry.source.group === "processor_native" &&
      !input.nativeToolsNotHeld.includes(entry.address),
  )
  return harnessMakesImages
    ? input.callables.filter(
        (entry) =>
          entry.image !== true || entry.source.group === "processor_native",
      )
    : input.callables
}

function commitAttemptCallableRoster(input: {
  readonly roster: EffectiveCallableRoster
  readonly processorRevision: string
  readonly nativeManifestDigest: string | null
  readonly admissionRevision: string
}): AttemptCallableRosterCommitment {
  return {
    processorId: input.roster.processorId,
    processorRevision: input.processorRevision,
    nativeManifestDigest: input.nativeManifestDigest,
    admissionRevision: input.admissionRevision,
    callables: input.roster.callables.map((entry) => ({
      address: entry.address,
      source: { ...entry.source },
      fingerprint: entry.fingerprint,
      exposure: entry.effectiveExposure,
    })),
  }
}

export function commitExecutionSelectionCallableRoster(input: {
  readonly selection: ExecutionSelectionResolution
  readonly policy: SpaceCallableAdmissionPolicy
  readonly nativeManifestDigest: string | null
  readonly codeMode: boolean
  readonly defersTools?: boolean
  readonly programSurface: boolean
  readonly taskTools?: ReadonlyArray<string>
  readonly nativeToolsNotHeld?: ReadonlyArray<string>
}): Effect.Effect<AttemptCallableRosterCommitment, CallableAdmissionError> {
  return Effect.gen(function* () {
    const roster = yield* effectiveCallableRoster({
      policy: input.policy,
      processorId: input.selection.execution.processorId,
      codeMode: input.codeMode,
      defersTools: input.defersTools === true,
      programSurface: input.programSurface,
      taskTools: input.taskTools,
      nativeToolsNotHeld: input.nativeToolsNotHeld,
    })
    if (
      input.nativeManifestDigest === null &&
      roster.callables.some(
        (entry) => entry.source.group === "processor_native",
      )
    ) {
      return yield* new CallableAdmissionError({
        code: "native_manifest_missing",
        message:
          "A selected Processor with native tools requires its verified native manifest digest before Attempt commitment.",
      })
    }
    return commitAttemptCallableRoster({
      roster,
      processorRevision: input.selection.processorVersion,
      nativeManifestDigest: input.nativeManifestDigest,
      admissionRevision: input.policy.revision,
    })
  })
}

export function shellTaskRunOff(input: {
  readonly executor:
    | { readonly kind: string; readonly language?: string | undefined }
    | undefined
  readonly tools: ReadonlyArray<string> | undefined
  readonly policy: SpaceCallableAdmissionPolicy | undefined
}) {
  if (input.executor?.kind !== "program" || input.executor.language !== "shell")
    return undefined
  const entry = input.policy?.entries.find(
    (candidate) => candidate.address === PROGRAM_RUN_ADDRESS,
  )
  if (
    entry !== undefined &&
    callableAdmissionExposure({ entry, codeMode: true }) === "off"
  )
    return "run_off: A shell Task runs its command with run(), and its Space's tool list turns run off."
  if (!taskToolsAllow(input.tools, PROGRAM_RUN_ADDRESS))
    return "run_off: A shell Task runs its command with run(), and its tools leave run out."
  return undefined
}
