import { personRef } from "@outer/gate/contracts/context-identity"
import {
  SpaceRulesStore,
  taskRulesPin,
  type SpaceRulesPin,
} from "#outer/spaces/space-rules"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { readSpaceFolderSkills } from "#outer/spaces/services/space-folder-skills"
import type { SkillFolderTask } from "#outer/spaces/services/folder-skill-package"
import { initialTaskTurn } from "#outer/task/projections/submission"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { taskRuntimeTenancy } from "#outer/task/invocation/runtime/task-runtime-context"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { CollectiveSpaceComposition } from "#outer/collectives/collective-space-composition"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  buildOwnerPreparedSkillRegistry,
  selectCurrentPreparedSkills,
} from "#outer/spaces/services/current-prepared-skill-registry"
import { resolvedSpaceCompositionFromManifest } from "#outer/spaces/space-composition"
import { currentActiveGatewayPluginRuntimeSourcesRevision } from "#outer/plugins/source-revision"
import { parseDeclarativeSkillFrontmatter } from "@outer/authoring/declarative-bundle-schema"
import { validatePreparedSkillEntryIntegrity } from "@outer/authoring"
import { GatewayRuntimePlanContext } from "@outer/gate"
import {
  EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION,
  type EffectiveSkillManifest,
  EffectiveSkillManifestSchema,
  type EffectiveSkillManifestEntry,
  type PreparedSkillPackageMember,
  PreparedSkillSelectionRequestSchema,
} from "@outer/gate/contracts"
import {
  type GatewayRecord,
  GatewayRecordSchema,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
  type Types,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { PlatformError } from "effect/PlatformError"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { sha256Hex } from "#outer/crypto/hash"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { effectiveSkillManifestDigest as effectiveSkillManifestDigestImplementation } from "#outer/task/invocation/effective-skill-manifest-digest"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { SpaceServiceCatalog } from "#outer/plugins/space-service-catalog"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { ActiveGatewayPluginRuntimeSourcesRevisionService } from "#outer/plugins/source-revision"
import {
  putSkillObjectBytes,
  readSkillObjectBytes,
} from "#outer/task/invocation/skill-object-store"
import { activeRuntimePlanForSpace } from "#outer/runtime/effective-plan"
import { resolveCurrentPreparedSkillsForAdmission } from "#outer/spaces/services/current-prepared-skill-registry"
import { resolveRuntimeSpace } from "#outer/spaces/services/runtime-space-resolution"
import {
  EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION_V2,
  PREPARED_SKILL_SELECTION_REQUEST_SCHEMA_VERSION,
} from "@outer/gate/contracts/prepared-skill"
import * as Crypto from "@outer/utils/crypto"

export const PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY =
  "preparedSkillSelectionRequest"
export const EFFECTIVE_SKILL_MANIFEST_RESERVED_INPUT_KEY =
  "effectiveSkillManifest"

const prohibitedSkillAuthorityKeys = new Set([
  "dynamicSkillRoots",
  "filePath",
  "packageSpecifier",
  "rootDir",
  "runScopedSkills",
  "skillFile",
  "sourceRoot",
])

const decodeManifest = Schema.decodeUnknownEffect(
  EffectiveSkillManifestSchema,
  {
    onExcessProperty: "error",
  },
)
const decodeSelectionRequest = Schema.decodeUnknownEffect(
  PreparedSkillSelectionRequestSchema,
  { onExcessProperty: "error" },
)

function record(value: GatewayUnknownValue): GatewayRecord | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
  )
}

function prohibitedAuthorityPath(
  value: GatewayUnknownValue,
  path: ReadonlyArray<string> = [],
): string | null {
  if (Array.isArray(value)) {
    for (const [index, child] of value.entries()) {
      const found = prohibitedAuthorityPath(child, [...path, String(index)])
      if (found) return found
    }
    return null
  }
  const candidate = record(value)
  if (!candidate) return null
  for (const [key, child] of Object.entries(candidate)) {
    const next = [...path, key]
    if (prohibitedSkillAuthorityKeys.has(key)) return next.join(".")
    const found = prohibitedAuthorityPath(child, next)
    if (found) return found
  }
  return null
}

function preparedSkillSelectionRequestFromAttemptInput(
  attemptInput: GatewayRecord,
) {
  return Effect.gen(function* () {
    if (
      attemptInput[EFFECTIVE_SKILL_MANIFEST_RESERVED_INPUT_KEY] !== undefined
    ) {
      return yield* Effect.fail(
        new Error(
          "Invocation callers cannot author an effective skill manifest.",
        ),
      )
    }
    const authoredRequest =
      attemptInput[PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY]
    const selectionRequest =
      authoredRequest === undefined
        ? { schemaVersion: PREPARED_SKILL_SELECTION_REQUEST_SCHEMA_VERSION }
        : authoredRequest
    const prohibited = prohibitedAuthorityPath(selectionRequest, [
      PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY,
    ])
    if (prohibited) {
      return yield* Effect.fail(
        new Error(
          `Invocation skill selection contains prohibited path authority at ${prohibited}.`,
        ),
      )
    }
    return yield* decodeSelectionRequest(selectionRequest)
  })
}

function preparedSkillSelectionRequestForTask(input: {
  readonly attemptInput: GatewayRecord
  readonly submissionMetadata?: GatewayRecord
}) {
  return Effect.gen(function* () {
    const attemptRequest = yield* preparedSkillSelectionRequestFromAttemptInput(
      input.attemptInput,
    )
    const durableRequest =
      input.submissionMetadata?.[PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY]
    if (durableRequest === undefined) return attemptRequest
    const request = yield* preparedSkillSelectionRequestFromAttemptInput({
      [PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY]: durableRequest,
    })
    if (
      input.attemptInput[PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY] !==
        undefined &&
      canonicalJson(request) !== canonicalJson(attemptRequest)
    ) {
      return yield* Effect.fail(
        new Error(
          "Invocation skill selection conflicts with the immutable Task submission Evidence.",
        ),
      )
    }
    return request
  })
}

function effectiveSkillManifestDigest(
  manifest: Omit<EffectiveSkillManifest, "digest">,
) {
  return effectiveSkillManifestDigestImplementation(manifest)
}

export function validateEffectiveSkillManifest(value: GatewayUnknownValue) {
  return Effect.gen(function* () {
    const manifest = yield* decodeManifest(value)
    const { digest, ...body } = manifest
    const expected = yield* effectiveSkillManifestDigest(body)
    if (digest !== expected) {
      return yield* Effect.fail(
        new Error("Effective skill manifest digest does not match."),
      )
    }
    return manifest
  })
}

function verifyMemberBytes(input: {
  readonly skillId: string
  readonly member: PreparedSkillPackageMember
  readonly bytes: Uint8Array
}) {
  return Effect.gen(function* () {
    if (input.bytes.byteLength !== input.member.bytes) {
      return yield* Effect.fail(
        new Error(
          `Prepared skill "${input.skillId}" member ${input.member.path} byte count drifted.`,
        ),
      )
    }
    const address = `sha256:${yield* sha256Hex([input.bytes])}`
    if (address !== input.member.contentAddress) {
      return yield* Effect.fail(
        new Error(
          `Prepared skill "${input.skillId}" member ${input.member.path} content digest drifted.`,
        ),
      )
    }
    return input.bytes
  })
}

function safePluginMemberPath(input: {
  readonly path: Path
  readonly artifactRoot: string
  readonly skillId: string
  readonly memberPath: string
}) {
  const root = input.path.resolve(input.artifactRoot)
  const candidate = input.path.resolve(
    root,
    "skills",
    input.skillId,
    input.memberPath,
  )
  const relative = input.path.relative(root, candidate)
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${input.path.sep}`) ||
    input.path.isAbsolute(relative)
  ) {
    throw new Error(
      `Prepared skill "${input.skillId}" member escapes its prepared plugin artifact.`,
    )
  }
  return candidate
}

function validatePreparedSkillFrontmatter(input: {
  readonly entry: EffectiveSkillManifestEntry
  readonly members: ReadonlyArray<{
    readonly path: string
    readonly bytes: Uint8Array
  }>
}) {
  return Effect.gen(function* () {
    const document = input.members.find(
      (member) => member.path === input.entry.preparedSkill.document.path,
    )
    if (!document) {
      return yield* Effect.fail(
        new Error(
          `Prepared skill "${input.entry.preparedSkill.skillId}" is missing SKILL.md.`,
        ),
      )
    }
    const source = yield* Effect.try({
      try: () =>
        new TextDecoder("utf-8", { fatal: true }).decode(document.bytes),
      catch: () =>
        new Error(
          `Prepared skill "${input.entry.preparedSkill.skillId}" SKILL.md is not valid UTF-8.`,
        ),
    })
    const frontmatter = yield* parseDeclarativeSkillFrontmatter(source)
    if (
      frontmatter.name !== input.entry.preparedSkill.skillId ||
      frontmatter.description !==
        input.entry.preparedSkill.display.description ||
      (frontmatter["disable-model-invocation"] ?? false) !==
        input.entry.preparedSkill.policy.disableModelInvocation
    ) {
      return yield* Effect.fail(
        new Error(
          `Prepared skill "${input.entry.preparedSkill.skillId}" frontmatter does not match its prepared identity.`,
        ),
      )
    }
    return undefined
  })
}

function materializeSelectionEntry(input: {
  readonly plan: Parameters<
    typeof resolveCurrentPreparedSkillsForAdmission
  >[0]["plan"]
  readonly entry: EffectiveSkillManifestEntry
}) {
  return Effect.gen(function* () {
    yield* validatePreparedSkillEntryIntegrity(input.entry.preparedSkill)
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const plugin =
      input.entry.source.kind === "prepared_plugin"
        ? input.plan.pluginModules.find(
            (candidate) => candidate.pluginId === input.entry.source.sourceId,
          )
        : undefined
    const metadata = record(plugin?.sourceMetadata)
    const artifactRoot =
      typeof metadata?.artifactRoot === "string" && metadata.artifactRoot.trim()
        ? metadata.artifactRoot
        : null
    if (input.entry.source.kind === "prepared_plugin" && !artifactRoot) {
      return yield* Effect.fail(
        new Error(
          `Prepared plugin skill "${input.entry.preparedSkill.skillId}" has no authenticated artifact custody.`,
        ),
      )
    }
    const preparedArtifactRoot = artifactRoot
    const members = yield* Effect.forEach(
      input.entry.preparedSkill.package.members,
      (member) =>
        Effect.gen(function* () {
          const bytes =
            input.entry.source.kind === "prepared_plugin"
              ? preparedArtifactRoot === null
                ? yield* Effect.fail(
                    new Error(
                      `Prepared plugin skill "${input.entry.preparedSkill.skillId}" has no authenticated artifact custody.`,
                    ),
                  )
                : yield* fileSystem.readFile(
                    safePluginMemberPath({
                      path,
                      artifactRoot: preparedArtifactRoot,
                      skillId: input.entry.preparedSkill.skillId,
                      memberPath: member.path,
                    }),
                  )
              : yield* readSkillObjectBytes(member.contentAddress)
          yield* verifyMemberBytes({
            skillId: input.entry.preparedSkill.skillId,
            member,
            bytes,
          })
          if (input.entry.source.kind === "prepared_plugin") {
            const stored = yield* putSkillObjectBytes({
              bytes,
              mediaType: member.mediaType,
            })
            if (stored.contentAddress !== member.contentAddress) {
              return yield* Effect.fail(
                new Error(
                  `Prepared skill "${input.entry.preparedSkill.skillId}" object-store address drifted.`,
                ),
              )
            }
          }
          return { member, bytes }
        }),
      { concurrency: 8 },
    )
    yield* validatePreparedSkillFrontmatter({
      entry: input.entry,
      members: members.map(({ member, bytes }) => ({
        path: member.path,
        bytes,
      })),
    })
    return members
  })
}

export function readEffectiveSkillManifestPackages(value: GatewayUnknownValue) {
  return Effect.gen(function* () {
    const manifest = yield* validateEffectiveSkillManifest(value)
    return yield* Effect.forEach(
      manifest.entries,
      (entry) =>
        Effect.gen(function* () {
          yield* validatePreparedSkillEntryIntegrity(entry.preparedSkill)
          const members = yield* Effect.forEach(
            entry.preparedSkill.package.members,
            (member) =>
              Effect.gen(function* () {
                const bytes = yield* readSkillObjectBytes(member.contentAddress)
                yield* verifyMemberBytes({
                  skillId: entry.preparedSkill.skillId,
                  member,
                  bytes,
                })
                return { ...member, bytes }
              }),
            { concurrency: 8 },
          )
          yield* validatePreparedSkillFrontmatter({ entry, members })
          return { entry, members }
        }),
      { concurrency: 8 },
    )
  })
}

export type EffectiveSkillManifestAdmissionInput = {
  readonly personId: string
  readonly spaceId: string
  readonly rules?: SpaceRulesPin
  readonly folderTask?: SkillFolderTask | undefined
  readonly attemptInput: GatewayRecord
  readonly apiAccessPlugins?: ReadonlySet<string>
}

type EffectiveSkillManifestAdmissionEnvironment =
  | Crypto.Crypto
  | ProductDistributionService
  | LoadedPlugins
  | WorkspaceAuthorityService

export type EffectiveSkillManifestAdmissionServiceApi = {
  readonly resolve: (
    input: EffectiveSkillManifestAdmissionInput,
  ) => Effect.Effect<
    EffectiveSkillManifest,
    Error | PlatformError | Schema.SchemaError,
    EffectiveSkillManifestAdmissionEnvironment
  >
  readonly resolveForTask: (input: {
    readonly taskId: string
    readonly attemptInput: GatewayRecord
    readonly apiAccessPlugins?: ReadonlySet<string>
  }) => Effect.Effect<
    EffectiveSkillManifest,
    Error | PlatformError | Schema.SchemaError,
    EffectiveSkillManifestAdmissionEnvironment
  >
}

export class EffectiveSkillManifestAdmissionService extends EffectContext.Service<
  EffectiveSkillManifestAdmissionService,
  EffectiveSkillManifestAdmissionServiceApi
>()("@outer/distro/EffectiveSkillManifestAdmissionService") {}

export const effectiveSkillManifestAdmissionServiceLayer = Layer.effect(
  EffectiveSkillManifestAdmissionService,
  Effect.gen(function* () {
    const activeRuntimeSources =
      yield* ActiveGatewayPluginRuntimeSourcesRevisionService
    const spaces = yield* OuterSpacesRepository
    const fileSystem = yield* FileSystem
    const runtimePlan = yield* GatewayRuntimePlanContext
    const path = yield* Path
    const tasks = yield* TaskQueryService
    const contexts = yield* ContextIdentityPersistenceRepository
    const collectiveComposition = yield* CollectiveSpaceComposition
    const rulesStore = yield* SpaceRulesStore
    const folders = yield* SpaceFolderRepository
    const resourceRuntime = yield* SpaceFolderRuntimeService
    const serviceCatalog = yield* SpaceServiceCatalog
    const personalSpace = (
      input: Pick<
        EffectiveSkillManifestAdmissionInput,
        "personId" | "spaceId" | "rules"
      >,
    ) =>
      Effect.gen(function* () {
        const plan = yield* activeRuntimePlanForSpace({
          personId: input.personId,
          spaceId: input.spaceId,
        })
        const space = yield* resolveRuntimeSpace({
          personId: input.personId,
          plan,
          spaceId: input.spaceId,
          rules: input.rules,
        })
        if (!space) {
          return yield* Effect.fail(
            new Error(
              `Invocation Space "${input.spaceId}" has no current prepared composition.`,
            ),
          )
        }
        return { plan, space }
      })
    const ownedRegistry = (
      owned: Effect.Success<
        ReturnType<typeof collectiveComposition.resolveForTask>
      >,
      rules: SpaceRulesPin | undefined,
      taskId: string,
    ) =>
      Effect.gen(function* () {
        return yield* buildOwnerPreparedSkillRegistry({
          ...owned.ownerScope,
          plan: owned.plan,
          composition: resolvedSpaceCompositionFromManifest(
            owned.space.space.manifest,
          ),
          runtimeInventoryRevision:
            yield* currentActiveGatewayPluginRuntimeSourcesRevision(),
          folderSkills: yield* readSpaceFolderSkills({
            spaceId: owned.ownerScope.spaceId,
            rules,
            folderTask: { taskId, owner: owned.ownerScope.ownerPrincipal },
          }).pipe(
            Effect.provideService(SpaceRulesStore, rulesStore),
            Effect.provideService(SpaceFolderRepository, folders),
            Effect.provideService(SpaceFolderRuntimeService, resourceRuntime),
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
          ),
        })
      })
    const skillScopeOfTask = (taskId: string) =>
      Effect.gen(function* () {
        const task = yield* tasks.getTask(taskId)
        const binding = yield* tasks.getTaskOwnerBinding(taskId)
        if (
          Option.isNone(task) ||
          !binding ||
          binding.rootRef.taskId !== task.value.rootRef.taskId
        ) {
          return yield* Effect.fail(
            new Error(
              "Prepared skill admission requires actual immutable Task tenancy.",
            ),
          )
        }
        if (binding.ownerPrincipal.kind !== "context_identity")
          return {
            kind: "owned" as const,
            task: task.value,
            owned: yield* collectiveComposition.resolveForTask(taskId),
          }
        const actor = personRef(task.value.identity.personId)
        const tenancy = yield* taskRuntimeTenancy({
          task: task.value,
          ownerPrincipal: binding.ownerPrincipal,
        }).pipe(
          Effect.provideService(ContextIdentityPersistenceRepository, contexts),
        )
        if (
          !ownerPrincipalRefsEqual(actor, binding.ownerPrincipal) &&
          tenancy.memberOf === null
        ) {
          return yield* Effect.fail(
            new Error(
              "Personal skill admission requires the actual root Task owner or a member's Task in the owner's Space.",
            ),
          )
        }
        return {
          kind: "personal" as const,
          task: task.value,
          request: {
            personId: tenancy.request.personId,
            spaceId: task.value.identity.spaceId,
            folderTask: { taskId, owner: binding.ownerPrincipal },
            ...(tenancy.request.rules === undefined
              ? {}
              : { rules: tenancy.request.rules }),
          },
        }
      })
    const resolve = (input: EffectiveSkillManifestAdmissionInput) => {
      const resolved = Effect.gen(function* () {
        const request = yield* preparedSkillSelectionRequestFromAttemptInput(
          input.attemptInput,
        )
        const { plan, space } = yield* personalSpace(input)
        const selection = yield* resolveCurrentPreparedSkillsForAdmission({
          admissionStage: "before_attempt_commit",
          personId: input.personId,
          space,
          plan,
          request,
          rules: input.rules,
          folderTask: input.folderTask,
          ...(input.apiAccessPlugins === undefined
            ? {}
            : { apiAccessPlugins: input.apiAccessPlugins }),
        })
        const entries: EffectiveSkillManifestEntry[] = selection.entries.map(
          (selected) => ({
            preparedSkill: selected.preparedSkill,
            selectionReason: selected.selectionReason,
            source: selected.source,
            installAnnouncement: null,
            diagnostics: [],
          }),
        )
        yield* Effect.forEach(
          entries,
          (entry) => materializeSelectionEntry({ plan, entry }),
          { concurrency: 4, discard: true },
        )
        const body = {
          schemaVersion: EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION,
          spaceId: input.spaceId,
          currentRegistryRevision: selection.registryRevision,
          runtimeInventoryRevision: selection.runtimeInventoryRevision,
          selectionDigest: selection.digest,
          entries,
          diagnostics: selection.diagnostics,
        } as const
        return yield* validateEffectiveSkillManifest({
          ...body,
          digest: yield* effectiveSkillManifestDigest(body),
        })
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof PlatformError
            ? cause
            : new Error("Effective Skill manifest admission failed.", {
                cause,
              }),
        ),
        Effect.provideService(
          ActiveGatewayPluginRuntimeSourcesRevisionService,
          activeRuntimeSources,
        ),
        Effect.provideService(OuterSpacesRepository, spaces),
        Effect.provideService(SpaceServiceCatalog, serviceCatalog),
        Effect.provideService(SpaceRulesStore, rulesStore),
        Effect.provideService(SpaceFolderRepository, folders),
        Effect.provideService(SpaceFolderRuntimeService, resourceRuntime),
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(GatewayRuntimePlanContext, runtimePlan),
        Effect.provideService(Path, path),
      )
      return resolved
    }
    return EffectiveSkillManifestAdmissionService.of({
      resolve,
      resolveForTask: (input) =>
        Effect.gen(function* () {
          const scope = yield* skillScopeOfTask(input.taskId)
          const task = scope.task
          if (scope.kind === "personal") {
            const memberRequest: Types.Mutable<EffectiveSkillManifestAdmissionInput> =
              {
                ...scope.request,
                attemptInput: {
                  ...input.attemptInput,
                  [PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY]:
                    yield* preparedSkillSelectionRequestForTask({
                      attemptInput: input.attemptInput,
                      submissionMetadata:
                        initialTaskTurn(task)?.submission.metadata,
                    }),
                },
              }
            if (input.apiAccessPlugins !== undefined)
              memberRequest.apiAccessPlugins = input.apiAccessPlugins
            return yield* resolve(memberRequest)
          }
          const owned = scope.owned
          const request = yield* preparedSkillSelectionRequestForTask({
            attemptInput: input.attemptInput,
            submissionMetadata: initialTaskTurn(task)?.submission.metadata,
          })
          const registry = yield* ownedRegistry(
            owned,
            taskRulesPin(task),
            input.taskId,
          )
          const selection = yield* selectCurrentPreparedSkills({
            registry,
            request,
            ...(input.apiAccessPlugins === undefined
              ? {}
              : { apiAccessPlugins: input.apiAccessPlugins }),
          })
          const entries: EffectiveSkillManifestEntry[] = selection.entries.map(
            (entry) => ({
              ...entry,
              installAnnouncement: null,
              diagnostics: [],
            }),
          )
          yield* Effect.forEach(
            entries,
            (entry) => materializeSelectionEntry({ plan: owned.plan, entry }),
            { concurrency: 4, discard: true },
          )
          const body = {
            schemaVersion: EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION_V2,
            ownerScope: owned.ownerScope,
            spaceId: owned.space.space.id,
            currentRegistryRevision: selection.registryRevision,
            runtimeInventoryRevision: selection.runtimeInventoryRevision,
            selectionDigest: selection.digest,
            entries,
            diagnostics: selection.diagnostics,
          }
          return yield* validateEffectiveSkillManifest({
            ...body,
            digest: yield* effectiveSkillManifestDigest(body),
          })
        }).pipe(
          Effect.provideService(
            ActiveGatewayPluginRuntimeSourcesRevisionService,
            activeRuntimeSources,
          ),
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.mapError((cause) =>
            cause instanceof PlatformError
              ? cause
              : new Error("Effective Skill manifest admission failed.", {
                  cause,
                }),
          ),
        ),
    })
  }),
)
