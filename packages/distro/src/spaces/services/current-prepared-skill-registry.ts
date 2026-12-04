import { personRef } from "@outer/gate/contracts/context-identity"
import type { SkillFolderTask } from "#outer/spaces/services/folder-skill-package"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import {
  OwnerPreparedSkillRegistrySchema,
  PreparedSkillAdmissionRegistrySchema,
  type OwnerPreparedSkillRegistry,
  OWNER_PREPARED_SKILL_REGISTRY_SCHEMA_VERSION,
} from "@outer/gate/contracts/prepared-skill"
import {
  type GatewayRecord,
  GatewayRecordSchema,
  type GatewayRuntimePlan,
  type GatewaySpace,
  type GatewayUnknownValue,
} from "@outer/gate"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  CURRENT_PREPARED_SKILL_REGISTRY_SCHEMA_VERSION,
  type CurrentPreparedSkillRegistry,
  CurrentPreparedSkillRegistrySchema,
  type CurrentPreparedSkillRegistryEntry,
  type PreparedSkillEntry,
  PreparedSkillEntrySchema,
  type PreparedSkillSelection,
  type PreparedSkillSelectionRequest,
  PREPARED_SKILL_SELECTION_SCHEMA_VERSION,
  PreparedSkillSelectionRequestSchema,
  PreparedSkillSelectionSchema,
} from "@outer/gate/contracts"
import { Effect, Option, Predicate, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { sha256Hex } from "#outer/crypto/hash"
import { spaceBindingKey } from "#outer/spaces/binding-key"
import {
  type ResolvedSpaceComposition,
  resolvedSpaceCompositionFromManifest,
} from "#outer/spaces/space-composition"
import {
  currentActiveGatewayPluginRuntimeSourcesRevision,
  invalidateActiveGatewayPluginRuntimeSourcesCache,
} from "#outer/plugins/source-revision"
import {
  OuterSpacesRepository,
  type SpaceBindingRecord,
  SpaceOwnerOperationError,
} from "#outer/spaces/repository"
import { nowIso } from "#outer/shared/time"
import { type SpaceRulesPin } from "#outer/spaces/space-rules"
import {
  readSpaceFolderSkills,
  type SpaceFolderSkills,
} from "#outer/spaces/services/space-folder-skills"
import * as Crypto from "@outer/utils/crypto"

type PreparedSkillRegistrySource = {
  readonly preparedSkill: PreparedSkillEntry
  readonly source: CurrentPreparedSkillRegistryEntry["source"]
  readonly ownerEnabled: boolean
}

type CurrentPreparedSkillRegistryInput = {
  readonly personId: string
  readonly spaceId: string
  readonly plan: GatewayRuntimePlan
  readonly composition: ResolvedSpaceComposition | undefined
  readonly spaceBindings: ReadonlyArray<SpaceBindingRecord>
  readonly runtimeInventoryRevision: number
  readonly folderSkills?: SpaceFolderSkills
}

export function writeCurrentPreparedSkillBinding(input: {
  readonly actingPrincipal: OwnerPrincipalRef
  readonly spaceSlug: string
  readonly skillId: string
  readonly enabled: boolean
}) {
  return Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const space = yield* spaces.getUserSpace(
      input.actingPrincipal,
      input.spaceSlug,
    )
    if (space === null)
      return yield* new SpaceOwnerOperationError({
        code: "space_owner_mismatch",
        message: `Space "${input.spaceSlug}" was not found for the acting owner principal.`,
        spaceSlug: input.spaceSlug,
        expectedOwnerPrincipal: input.actingPrincipal,
      })
    yield* spaces.upsertSpaceBinding(input.actingPrincipal, {
      key: spaceBindingKey(space.id, input.skillId),
      spaceId: space.id,
      kind: "skill",
      itemId: input.skillId,
      enabled: input.enabled,
      updatedAt: nowIso(),
    })
    return yield* invalidateActiveGatewayPluginRuntimeSourcesCache({
      reason: `space-skill-selection:${input.spaceSlug}:${input.skillId}`,
    })
  })
}

const decodePreparedSkill = Schema.decodeUnknownSync(PreparedSkillEntrySchema, {
  onExcessProperty: "error",
})
const decodeRegistry = Schema.decodeUnknownSync(
  CurrentPreparedSkillRegistrySchema,
  { onExcessProperty: "error" },
)
const decodeSelectionRequest = Schema.decodeUnknownSync(
  PreparedSkillSelectionRequestSchema,
  { onExcessProperty: "error" },
)
const decodeSelection = Schema.decodeUnknownSync(PreparedSkillSelectionSchema, {
  onExcessProperty: "error",
})

const decodeGatewayRecordOption =
  Schema.decodeUnknownOption(GatewayRecordSchema)

function record(value: GatewayUnknownValue): GatewayRecord | null {
  return Option.getOrNull(decodeGatewayRecordOption(value))
}

function contentAddress(value: GatewayUnknownValue, label: string): string {
  if (!Predicate.isString(value) || !value.trim()) {
    throw new Error(`${label} is missing its prepared fingerprint.`)
  }
  const normalized = value.startsWith("sha256:") ? value : `sha256:${value}`
  if (!/^sha256:[a-f0-9]{64}$/u.test(normalized)) {
    throw new Error(`${label} has an invalid prepared fingerprint.`)
  }
  return normalized
}

function pluginPreparedSkills(
  plan: GatewayRuntimePlan,
): ReadonlyArray<PreparedSkillRegistrySource> {
  return plan.pluginModules.flatMap((plugin) => {
    const metadata = record(plugin.sourceMetadata)
    const contributions = record(metadata?.contributions)
    const contributes = record(contributions?.contributes)
    const skills = contributes?.skills
    if (skills === undefined) return []
    if (!Array.isArray(skills)) {
      throw new Error(
        `Prepared plugin "${plugin.pluginId}" has an invalid skill contribution inventory.`,
      )
    }
    const bundleFingerprint = contentAddress(
      metadata?.artifactFingerprint ??
        record(metadata?.integrity)?.artifactFingerprint,
      `Prepared plugin "${plugin.pluginId}"`,
    )
    return skills.map((candidate) => {
      const preparedSkill = decodePreparedSkill(candidate)
      if (
        preparedSkill.owner.kind !== "plugin" ||
        preparedSkill.owner.ownerId !== plugin.pluginId ||
        preparedSkill.bundle.bundleId !== plugin.pluginId
      ) {
        throw new Error(
          `Prepared skill "${preparedSkill.skillId}" owner does not match plugin "${plugin.pluginId}".`,
        )
      }
      return {
        preparedSkill,
        source: {
          kind: "prepared_plugin",
          sourceId: plugin.pluginId,
          bundleFingerprint,
        },
        ownerEnabled: plugin.enabled !== false,
      } satisfies PreparedSkillRegistrySource
    })
  })
}

const canonicalJson = sharedCanonicalJson

function digest(value: GatewayUnknownValue) {
  return sha256Hex([canonicalJson(value)]).pipe(
    Effect.map((hash) => `sha256:${hash}`),
  )
}

function codeUnitOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function currentEntry(input: {
  readonly source: PreparedSkillRegistrySource
  readonly composition: ResolvedSpaceComposition | undefined
  readonly spaceBindings: ReadonlyArray<SpaceBindingRecord>
}): CurrentPreparedSkillRegistryEntry {
  const skillId = input.source.preparedSkill.skillId
  const selectedBySpace =
    input.composition?.skills.some(
      (reference) => reference.id === skillId && reference.enabled !== false,
    ) ?? false
  const explicitlyEnabled =
    input.composition?.skillPolicy?.enabled?.includes(skillId) ?? false
  const explicitlyDisabled =
    input.composition?.skillPolicy?.disabled?.includes(skillId) ?? false
  const binding = input.spaceBindings.find(
    (candidate) => candidate.kind === "skill" && candidate.itemId === skillId,
  )
  const ownerEnabled = input.source.ownerEnabled
  const enabledBySpace =
    binding?.enabled ??
    (explicitlyDisabled
      ? false
      : explicitlyEnabled ||
          input.source.source.kind === "space_folder" ||
          input.source.source.kind === "folder"
        ? true
        : selectedBySpace)
  const enabled = ownerEnabled && enabledBySpace
  const selectionReason = !ownerEnabled
    ? "owner_disabled"
    : binding?.enabled === false || explicitlyDisabled
      ? "space_policy_disabled"
      : binding?.enabled === true || explicitlyEnabled
        ? "space_policy_enabled"
        : "space_default"
  return {
    preparedSkill: input.source.preparedSkill,
    source: input.source.source,
    enabled,
    selectionReason,
    diagnostics: [],
  }
}

function buildPreparedRegistryEntries(
  input: Omit<CurrentPreparedSkillRegistryInput, "personId">,
): Effect.Effect<
  Pick<CurrentPreparedSkillRegistry, "entries" | "diagnostics">,
  Error | PlatformError,
  Crypto.Crypto
> {
  return Effect.gen(function* () {
    if (
      !Number.isSafeInteger(input.runtimeInventoryRevision) ||
      input.runtimeInventoryRevision < 0
    ) {
      return yield* Effect.fail(
        new Error(
          "Current prepared skill registry requires a valid runtime inventory revision.",
        ),
      )
    }
    const sources = [
      ...pluginPreparedSkills(input.plan),
      ...(input.folderSkills?.entries ?? []),
    ].sort((left, right) =>
      codeUnitOrder(left.preparedSkill.identity, right.preparedSkill.identity),
    )
    const diagnostics: CurrentPreparedSkillRegistry["diagnostics"][number][] = [
      ...(input.folderSkills?.diagnostics ?? []),
    ]
    const identityCounts = new Map<string, number>()
    const skillIdCounts = new Map<string, number>()
    for (const source of sources) {
      identityCounts.set(
        source.preparedSkill.identity,
        (identityCounts.get(source.preparedSkill.identity) ?? 0) + 1,
      )
      const collisionKey =
        source.preparedSkill.skillId.toLocaleLowerCase("en-US")
      skillIdCounts.set(
        collisionKey,
        (skillIdCounts.get(collisionKey) ?? 0) + 1,
      )
    }
    for (const source of sources) {
      if ((identityCounts.get(source.preparedSkill.identity) ?? 0) > 1) {
        diagnostics.push({
          code: "prepared_skill_identity_collision",
          message: `Prepared skill identity "${source.preparedSkill.identity}" is registered more than once.`,
          skillId: source.preparedSkill.skillId,
          identity: source.preparedSkill.identity,
        })
      }
      if (
        (skillIdCounts.get(
          source.preparedSkill.skillId.toLocaleLowerCase("en-US"),
        ) ?? 0) > 1
      ) {
        diagnostics.push({
          code: "prepared_skill_id_collision",
          message: `Prepared skill id "${source.preparedSkill.skillId}" is ambiguous.`,
          skillId: source.preparedSkill.skillId,
          identity: source.preparedSkill.identity,
        })
      }
    }
    const entries = sources.map((source) =>
      currentEntry({
        source,
        composition: input.composition,
        spaceBindings: input.spaceBindings.filter(
          (binding) => binding.spaceId === input.spaceId,
        ),
      }),
    )
    return { entries, diagnostics }
  })
}

export function buildCurrentPreparedSkillRegistry(
  input: CurrentPreparedSkillRegistryInput,
) {
  return Effect.gen(function* () {
    const { entries, diagnostics } = yield* buildPreparedRegistryEntries(input)
    const revision = yield* digest({
      schemaVersion: CURRENT_PREPARED_SKILL_REGISTRY_SCHEMA_VERSION,
      personId: input.personId,
      spaceId: input.spaceId,
      runtimeInventoryRevision: input.runtimeInventoryRevision,
      entries,
      diagnostics,
    })
    return decodeRegistry({
      schemaVersion: CURRENT_PREPARED_SKILL_REGISTRY_SCHEMA_VERSION,
      personId: input.personId,
      spaceId: input.spaceId,
      revision,
      runtimeInventoryRevision: input.runtimeInventoryRevision,
      entries,
      diagnostics,
    })
  })
}

export function buildOwnerPreparedSkillRegistry(input: {
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly spaceId: string
  readonly declarationDigest: string
  readonly plan: GatewayRuntimePlan
  readonly composition: ResolvedSpaceComposition
  readonly runtimeInventoryRevision: number
  readonly folderSkills?: SpaceFolderSkills
}) {
  return Effect.gen(function* () {
    const { entries, diagnostics } = yield* buildPreparedRegistryEntries({
      plan: input.plan,
      composition: input.composition,
      spaceId: input.spaceId,
      runtimeInventoryRevision: input.runtimeInventoryRevision,
      spaceBindings: [],
      ...(input.folderSkills === undefined
        ? {}
        : { folderSkills: input.folderSkills }),
    })
    const body = {
      schemaVersion: OWNER_PREPARED_SKILL_REGISTRY_SCHEMA_VERSION,
      ownerPrincipal: input.ownerPrincipal,
      spaceId: input.spaceId,
      declarationDigest: input.declarationDigest,
      runtimeInventoryRevision: input.runtimeInventoryRevision,
      entries,
      diagnostics,
    }
    return yield* Schema.decodeUnknownEffect(OwnerPreparedSkillRegistrySchema)({
      ...body,
      revision: yield* digest(body),
    })
  })
}

export function selectCurrentPreparedSkills(input: {
  readonly registry: CurrentPreparedSkillRegistry | OwnerPreparedSkillRegistry
  readonly request: PreparedSkillSelectionRequest
  readonly apiAccessPlugins?: ReadonlySet<string>
}): Effect.Effect<
  PreparedSkillSelection,
  Error | PlatformError,
  Crypto.Crypto
> {
  return Effect.gen(function* () {
    const registry = Schema.decodeUnknownSync(
      PreparedSkillAdmissionRegistrySchema,
    )(input.registry, { onExcessProperty: "error" })
    const request = decodeSelectionRequest(input.request)
    const fatalDiagnostics = registry.diagnostics.filter(
      (item) =>
        item.code !== "space_skill_invalid" &&
        item.code !== "folder_skill_invalid",
    )
    if (fatalDiagnostics.length > 0) {
      return yield* Effect.fail(
        new Error(
          `Current prepared skill registry is invalid: ${fatalDiagnostics.map((item) => item.code).join(", ")}.`,
        ),
      )
    }
    const identities = request.identities
      ? [...new Set(request.identities)].sort(codeUnitOrder)
      : null
    if (
      request.identities &&
      identities?.length !== request.identities.length
    ) {
      return yield* Effect.fail(
        new Error("Prepared skill selection contains duplicate identities."),
      )
    }
    const granted = registry.entries.flatMap((entry) =>
      !entry.enabled &&
      entry.selectionReason === "space_default" &&
      entry.source.kind === "prepared_plugin" &&
      input.apiAccessPlugins?.has(entry.source.sourceId) === true
        ? [
            {
              ...entry,
              enabled: true,
              selectionReason: "api_access_granted" as const,
            },
          ]
        : [],
    )
    const named = identities
      ? yield* Effect.forEach(identities, (identity) => {
          const matches = registry.entries.filter(
            (entry) => entry.preparedSkill.identity === identity,
          )
          const match = matches.length === 1 ? matches[0] : undefined
          return match === undefined
            ? Effect.fail(
                new Error(
                  `Prepared skill identity "${identity}" is unavailable or ambiguous.`,
                ),
              )
            : Effect.succeed(
                granted.find(
                  (entry) => entry.preparedSkill.identity === identity,
                ) ?? match,
              )
        })
      : registry.entries.filter((entry) => entry.enabled)
    const requested = [
      ...named,
      ...granted.filter(
        (entry) =>
          !named.some(
            (other) =>
              other.preparedSkill.identity === entry.preparedSkill.identity,
          ),
      ),
    ]
    for (const entry of requested) {
      if (!entry.enabled) {
        return yield* Effect.fail(
          new Error(
            `Prepared skill "${entry.preparedSkill.skillId}" is disabled or unavailable.`,
          ),
        )
      }
    }
    const entries = requested
      .map((entry) => ({
        preparedSkill: entry.preparedSkill,
        selectionReason: entry.selectionReason,
        source: entry.source,
      }))
      .sort((left, right) =>
        codeUnitOrder(
          left.preparedSkill.identity,
          right.preparedSkill.identity,
        ),
      )
    const selectionDigest = yield* digest({
      schemaVersion: PREPARED_SKILL_SELECTION_SCHEMA_VERSION,
      registryRevision: registry.revision,
      runtimeInventoryRevision: registry.runtimeInventoryRevision,
      entries,
      diagnostics: registry.diagnostics,
    })
    return decodeSelection({
      schemaVersion: PREPARED_SKILL_SELECTION_SCHEMA_VERSION,
      registryRevision: registry.revision,
      runtimeInventoryRevision: registry.runtimeInventoryRevision,
      digest: selectionDigest,
      entries,
      diagnostics: registry.diagnostics,
    })
  })
}

export function resolveCurrentPreparedSkillsForAdmission(input: {
  readonly admissionStage: "before_attempt_commit"
  readonly personId: string
  readonly space: GatewaySpace
  readonly plan: GatewayRuntimePlan
  readonly request: PreparedSkillSelectionRequest
  readonly apiAccessPlugins?: ReadonlySet<string>
  readonly rules?: SpaceRulesPin | undefined
  readonly folderTask?: SkillFolderTask | undefined
}) {
  return Effect.gen(function* () {
    const registry = yield* resolveCurrentPreparedSkillRegistry({
      personId: input.personId,
      space: input.space,
      plan: input.plan,
      rules: input.rules,
      folderTask: input.folderTask,
    })
    const selection = yield* selectCurrentPreparedSkills({
      registry,
      request: input.request,
      ...(input.apiAccessPlugins === undefined
        ? {}
        : { apiAccessPlugins: input.apiAccessPlugins }),
    })
    return selection
  })
}

export function resolveCurrentPreparedSkillRegistry(input: {
  readonly personId: string
  readonly space: GatewaySpace
  readonly plan: GatewayRuntimePlan
  readonly rules?: SpaceRulesPin | undefined
  readonly folderTask?: SkillFolderTask | undefined
}) {
  return Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const [runtimeInventoryRevision, spaceBindings] = yield* Effect.all(
      [
        currentActiveGatewayPluginRuntimeSourcesRevision(),
        spaces.listSpaceBindings(personRef(input.personId)),
      ] as const,
      { concurrency: "unbounded" },
    )
    return yield* buildCurrentPreparedSkillRegistry({
      personId: input.personId,
      spaceId: input.space.space.id,
      plan: input.plan,
      composition: resolvedSpaceCompositionFromManifest(
        input.space.space.manifest,
      ),
      spaceBindings,
      runtimeInventoryRevision,
      folderSkills: yield* readSpaceFolderSkills({
        spaceId: input.space.space.id,
        rules: input.rules,
        folderTask: input.folderTask,
      }),
    })
  })
}
