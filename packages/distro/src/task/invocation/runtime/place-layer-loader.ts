import { SpaceFolderRuntimeService } from "#outer/folders/service"
import type { GatewayPluginPlaceLayerInput } from "@outer/gate"
import {
  mergeRunnerExternalMounts,
  prepareWorkspaceIsolation,
  taskTemporaryHome,
  preparedSkillMountWorkspace,
  preparedSkillProcessorWorkspace,
  RunnerWorkspaceProjectionService,
  RunnerWorkspaceProjectionServiceLive,
  resolveExternalMountsForRunner,
  resolvePluginMountsForRunner,
  resolveProviderMountsForRunner,
  sandboxFolderExecutionHostCwd,
  sandboxTaskTemporaryHostDir,
  SandboxHostAuthService,
  SandboxHostPathsService,
  SandboxHostSpaceRuntimeService,
  sandboxRunInputFromRunnerSessionInput,
  type PreparedWorkspaceRun,
  PreparedWorkspaceRunSchema,
  prepareHostFolderWorkspace,
  type SandboxHostPreparedSkillPackage,
  WorkspaceProviderService,
  type WorkspaceProviderServiceApi,
  type WorkspaceProviderPrepareInput,
} from "@outer/services/sandbox"
import type { FolderLogicalMaterializationSet } from "@outer/gate/contracts/space-folders"
import {
  copyFolderContent,
  fileFolderContent,
  folderContentDigests,
  FolderContentService,
  type FolderContentStore,
} from "@outer/services/folder-content"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"
import { BunPath } from "@effect/platform-bun"
import {
  Deferred,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
  type Types,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { type GatewayWorkspaceProviderRuntimeSource } from "#outer/plugins/runtime-place-source"
import { MANAGER_COMPUTER_RUNNER_PROVIDER_ID } from "#outer/execution-host/manager-computer-runner"
import {
  PluginArtifactHost,
  type PluginArtifactHostCustodyLease,
  type PluginArtifactProviderExecutionBoundary,
  pluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { sha256Hex } from "#outer/crypto/hash"
import { canonicalJson } from "@outer/utils/canonical-json"
import { validateEffectiveSkillManifest } from "#outer/task/invocation/effective-skill-manifest"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION_V2 } from "@outer/gate/contracts/prepared-skill"
import { preparedSkillsDigest } from "#outer/task/invocation/prepared-skills-folder"
import * as Crypto from "@outer/utils/crypto"

type WorkspaceProviderCustody = {
  readonly executionBoundary: PluginArtifactProviderExecutionBoundary
  readonly lease: PluginArtifactHostCustodyLease
  readonly contentRoot: string
  readonly staged: StagedContent | undefined
}

type KeptSkills = {
  readonly digest: string
  readonly packages: ReadonlyArray<SandboxHostPreparedSkillPackage>
  readonly processorWorkspaceInput: Effect.Success<
    ReturnType<typeof preparedSkillProcessorWorkspace>
  >
}

type StagedContent = {
  readonly key: string
  readonly root: string
  readonly ready: Deferred.Deferred<void, unknown>
  holders: number
}

type GatewayHeldCapabilities = Pick<
  PreparedWorkspaceRun["init"]["capabilities"],
  "publishedCallables" | "mcpToolDefinitions"
>

function gatewayHeldCapabilitiesOf(
  init: PreparedWorkspaceRun["init"],
): GatewayHeldCapabilities {
  const held: Types.Mutable<GatewayHeldCapabilities> = {}
  if (init.capabilities.publishedCallables !== undefined)
    held.publishedCallables = init.capabilities.publishedCallables
  if (init.capabilities.mcpToolDefinitions !== undefined)
    held.mcpToolDefinitions = init.capabilities.mcpToolDefinitions
  return held
}

function withoutGatewayHeldCapabilities<
  Init extends PreparedWorkspaceRun["init"],
>(init: Init): Init {
  const {
    publishedCallables: _publishedCallables,
    mcpToolDefinitions: _mcpToolDefinitions,
    ...capabilities
  } = init.capabilities
  return { ...init, capabilities }
}

function preparedForProvider(prepared: PreparedWorkspaceRun) {
  return { ...prepared, init: withoutGatewayHeldCapabilities(prepared.init) }
}

function withGatewayHeldCapabilities(
  prepared: PreparedWorkspaceRun,
  held: GatewayHeldCapabilities,
): PreparedWorkspaceRun {
  return {
    ...prepared,
    init: {
      ...prepared.init,
      capabilities: { ...prepared.init.capabilities, ...held },
    },
  }
}

function withDeliveredSkills(input: {
  readonly prepared: PreparedWorkspaceRun
  readonly workspaceMaterialization: WorkspaceProviderPrepareInput["workspaceMaterialization"]
  readonly skills: KeptSkills["processorWorkspaceInput"]
  readonly runnerDirectories: {
    readonly workspaceProcessorDir: string
    readonly workspaceSkillsDir?: string | undefined
  }
}) {
  return Effect.gen(function* () {
    const skillsDir = input.runnerDirectories.workspaceSkillsDir
    if (
      input.workspaceMaterialization === "place" ||
      skillsDir === undefined ||
      input.skills.every((page) =>
        page.entries.every((entry) => entry.kind !== "file"),
      )
    )
      return input.prepared
    const delivered = yield* preparedSkillMountWorkspace({
      skills: input.skills,
      mounts: input.prepared.hostBinding.mounts,
      processorDir: input.runnerDirectories.workspaceProcessorDir,
      skillsDir,
    })
    const given = input.prepared.placeWorkspaceInputs ?? []
    if (
      delivered === undefined ||
      given.some(
        (pages) => pages[0].logicalTarget === delivered[0].logicalTarget,
      )
    )
      return input.prepared
    return {
      ...input.prepared,
      placeWorkspaceInputs: [...given, delivered],
    }
  })
}

const keptSkills = new WeakMap<object, KeptSkills>()
const stagedContent = new Map<string, StagedContent>()
const retiredStagedContent = new Set<StagedContent>()

const STAGED_CONTENT_PREFIX = "staged-"

function stageFolderContent(input: {
  readonly content: FolderContentStore
  readonly contentRoot: string
  readonly materializations: ReadonlyArray<FolderLogicalMaterializationSet>
}) {
  return fileFolderContent(input.contentRoot).pipe(
    Effect.flatMap((staged) =>
      copyFolderContent({
        from: input.content,
        to: staged,
        refs: folderContentDigests(input.materializations),
      }),
    ),
    Effect.provide(nodeStreamingHashLayer),
  )
}

function ingestFolderContent(input: {
  readonly content: FolderContentStore
  readonly contentRoot: string
  readonly materializations: ReadonlyArray<FolderLogicalMaterializationSet>
}) {
  return fileFolderContent(input.contentRoot).pipe(
    Effect.flatMap((staged) =>
      copyFolderContent({
        from: staged,
        to: input.content,
        refs: folderContentDigests(input.materializations),
      }),
    ),
    Effect.provide(nodeStreamingHashLayer),
  )
}

type WorkspaceProviderReleaseInput = Parameters<
  WorkspaceProviderServiceApi["release"]
>[0]

type WorkspaceProviderOperationInput =
  | WorkspaceProviderPrepareInput
  | WorkspaceProviderReleaseInput

function prepareAttemptWorkspaceProjection(
  input: Parameters<typeof prepareWorkspaceIsolation>[0] & {
    readonly path: Path
    readonly workspaceMaterialization: WorkspaceProviderPrepareInput["workspaceMaterialization"]
    readonly workspaceIsolationOwner: WorkspaceProviderPrepareInput["taskPlaceBinding"]["workspaceIsolationOwner"]
  },
) {
  const primaryWorkspaceRoot = input.workspaceLayout.primaryWorkspaceRoot
  return input.workspaceMaterialization === "place" &&
    input.workspaceIsolationOwner === "place_owned"
    ? primaryWorkspaceRoot === undefined
      ? prepareWorkspaceIsolation({ ...input, workspaceIsolation: null })
      : Effect.succeed({
          workspacePrimaryDir: primaryWorkspaceRoot,
          ...(input.workspaceLayout.localWorkspaceRoot
            ? { workspaceLocalDir: input.workspaceLayout.localWorkspaceRoot }
            : {}),
          workspaceExtraDir: taskTemporaryHome(
            input.taskTemporaryDir,
            input.path,
          ),
        })
    : prepareWorkspaceIsolation(input)
}

function workspaceProviderExecutionBoundary(input: {
  readonly attemptId: string
  readonly contentRoot: string
  readonly workspaceMaterialization: WorkspaceProviderPrepareInput["workspaceMaterialization"]
  readonly workspaceIsolationOwner: WorkspaceProviderPrepareInput["taskPlaceBinding"]["workspaceIsolationOwner"]
  readonly allowedReadPaths: ReadonlyArray<string>
  readonly placeReadPaths: ReadonlyArray<string>
  readonly allowedWritePaths: ReadonlyArray<string>
}): Extract<
  PluginArtifactProviderExecutionBoundary,
  { kind: "granted_host_calls" }
> {
  const placeOwnedStorage =
    input.workspaceMaterialization === "place" &&
    input.workspaceIsolationOwner === "place_owned"
  return {
    kind: "granted_host_calls",
    grantRef: `workspace:${input.attemptId}`,
    allowedHostCalls: [],
    allowedReadPaths: [
      ...(placeOwnedStorage ? input.placeReadPaths : input.allowedReadPaths),
      input.contentRoot,
    ],
    allowedWritePaths: [
      ...(placeOwnedStorage ? [] : input.allowedWritePaths),
      input.contentRoot,
    ],
  }
}

type WorkspaceProviderBackend = {
  readonly acquire: (
    executionBoundary: PluginArtifactProviderExecutionBoundary,
  ) => Effect.Effect<PluginArtifactHostCustodyLease, Error>
  readonly prepare: (
    serviceInput: WorkspaceProviderPrepareInput,
    executionBoundary: PluginArtifactProviderExecutionBoundary,
  ) => Effect.Effect<PreparedWorkspaceRun, Error>
  readonly release: (
    serviceInput: WorkspaceProviderReleaseInput,
    executionBoundary: PluginArtifactProviderExecutionBoundary,
  ) => Effect.Effect<void, Error>
}

export function resolveWorkspaceLayerFactory(
  provider: GatewayWorkspaceProviderRuntimeSource,
) {
  return Effect.succeed((input: GatewayPluginPlaceLayerInput) =>
    workspaceProviderLayer(
      input,
      Effect.gen(function* () {
        const host = yield* PluginArtifactHost
        const acquireProviderCustody = host.acquireProviderCustody
        if (!acquireProviderCustody) {
          return yield* Effect.fail(
            new Error(
              `Workspace provider ${provider.providerId} requires plugin-cell custody support.`,
            ),
          )
        }
        const scopeKey = pluginArtifactScopeKey({
          scope: "user",
          personId: input.personId,
        })
        const target = {
          kind: "workspace" as const,
          providerId: provider.providerId,
        }
        const context = {
          personId: input.personId,
          spaceSlug: input.spaceSlug,
          spaceId: input.spaceId,
        }
        const call = (
          operation: "prepare" | "release",
          serviceInput: WorkspaceProviderOperationInput,
          executionBoundary: PluginArtifactProviderExecutionBoundary,
        ) =>
          Effect.gen(function* () {
            if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
              process.stderr.write(
                `[workspace-provider-operation] start provider=${provider.providerId} operation=${operation}\n`,
              )
            }
            const response = yield* host.callProviderOperation({
              source: provider,
              scopeKey,
              target,
              operation,
              serviceInput,
              executionBoundary,
              context,
            })
            if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
              process.stderr.write(
                `[workspace-provider-operation] finish provider=${provider.providerId} operation=${operation} ok=${response.ok}\n`,
              )
            }
            return response.ok
              ? response.result
              : yield* Effect.fail(new Error(response.error.message))
          })
        const backend: WorkspaceProviderBackend = {
          acquire: (executionBoundary) =>
            acquireProviderCustody({
              source: provider,
              scopeKey,
              target,
              executionBoundary,
              context,
            }),
          prepare: (serviceInput, executionBoundary) =>
            call("prepare", serviceInput, executionBoundary).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(PreparedWorkspaceRunSchema),
              ),
              Effect.mapError((cause) =>
                cause instanceof Error
                  ? cause
                  : new Error(messageFromUnknown(cause)),
              ),
            ),
          release: (serviceInput, executionBoundary) =>
            call("release", serviceInput, executionBoundary).pipe(
              Effect.asVoid,
            ),
        }
        return backend
      }),
    ),
  )
}

export const managerComputerWorkspaceLayer = (
  input: GatewayPluginPlaceLayerInput,
) =>
  workspaceProviderLayer(
    input,
    Effect.succeed<WorkspaceProviderBackend>({
      acquire: () => Effect.succeed({ release: Effect.void }),
      prepare: (prepareInput) =>
        prepareHostFolderWorkspace({
          providerId: MANAGER_COMPUTER_RUNNER_PROVIDER_ID,
          prepareInput,
        }),
      release: () => Effect.void,
    }),
  )

function workspaceProviderLayer<R>(
  input: GatewayPluginPlaceLayerInput,
  backendOf: Effect.Effect<WorkspaceProviderBackend, Error, R>,
) {
  return Layer.effect(
    WorkspaceProviderService,
    Effect.gen(function* () {
      const backend = yield* backendOf
      const folderContent = Option.getOrUndefined(
        yield* Effect.serviceOption(FolderContentService),
      )
      const requireFolderContent =
        folderContent === undefined
          ? Effect.fail(
              new Error(
                "Workspace providers require the gateway Folder content store.",
              ),
            )
          : Effect.succeed(folderContent)
      const fileSystem = yield* FileSystem
      const hostPaths = yield* SandboxHostPathsService
      const workspaceAuthority = yield* Effect.serviceOption(
        WorkspaceAuthorityService,
      )
      const hostAuth = yield* SandboxHostAuthService
      const hostSpaceRuntime = yield* SandboxHostSpaceRuntimeService
      const crypto = yield* Crypto.Crypto
      const spaceRuntime = yield* Effect.acquireRelease(
        Effect.sync(() =>
          hostSpaceRuntime.createRuntime({ personId: input.personId }),
        ),
        (runtime) => Effect.sync(() => runtime.dispose()),
      )
      const providerCustodies = yield* Ref.make(
        new Map<string, WorkspaceProviderCustody>(),
      )
      const letGoStaged = (staged: StagedContent) =>
        Effect.suspend(() => {
          staged.holders -= 1
          if (staged.holders > 0 || stagedContent.get(spaceKey) === staged)
            return Effect.void
          retiredStagedContent.delete(staged)
          return fileSystem
            .remove(staged.root, { recursive: true, force: true })
            .pipe(Effect.ignore)
        })
      yield* Effect.addFinalizer(() =>
        Ref.getAndSet(
          providerCustodies,
          new Map<string, WorkspaceProviderCustody>(),
        ).pipe(
          Effect.flatMap((custodies) =>
            Effect.forEach(
              custodies.values(),
              (custody) =>
                custody.lease.release.pipe(
                  Effect.ignore,
                  Effect.andThen(
                    custody.staged === undefined
                      ? fileSystem
                          .remove(custody.contentRoot, {
                            recursive: true,
                            force: true,
                          })
                          .pipe(Effect.ignore)
                      : letGoStaged(custody.staged),
                  ),
                ),
              { concurrency: "unbounded", discard: true },
            ),
          ),
        ),
      )
      const requireProviderCustody = (leaseId: string) =>
        Ref.get(providerCustodies).pipe(
          Effect.flatMap((custodies) => {
            const custody = custodies.get(leaseId)
            return custody
              ? Effect.succeed(custody)
              : Effect.fail(
                  new Error(
                    `Workspace lease ${leaseId} has no live plugin-cell custody.`,
                  ),
                )
          }),
        )
      const spaceKey = canonicalJson([input.personId, input.spaceId])
      const skillsOf = (
        manifest: Parameters<
          typeof hostPaths.resolvePreparedSkillPackagesForAttempt
        >[0]["manifest"],
        content: FolderContentStore,
      ) =>
        Effect.gen(function* () {
          yield* validateEffectiveSkillManifest(manifest)
          const kept = keptSkills.get(hostPaths)
          if (kept !== undefined && kept.digest === manifest.digest) return kept
          const packages =
            yield* hostPaths.resolvePreparedSkillPackagesForAttempt({
              manifest,
            })
          const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
          const made: KeptSkills = {
            digest: manifest.digest,
            packages,
            processorWorkspaceInput: yield* preparedSkillProcessorWorkspace({
              packages,
              content: Option.isSome(folders)
                ? folders.value.heldContentStore(
                    `prepared-skills:${spaceKey}`,
                    content,
                  )
                : content,
            }),
          }
          keptSkills.set(hostPaths, made)
          return made
        })
      const holdStagedContent = (input: {
        readonly directory: string
        readonly refs: ReturnType<typeof folderContentDigests>
      }) =>
        Effect.gen(function* () {
          const path = yield* Path
          const key = yield* sha256Hex([
            canonicalJson(
              input.refs
                .map((ref) => [ref.contentDigest, ref.byteLength])
                .toSorted((left, right) =>
                  String(left[0]).localeCompare(String(right[0])),
                ),
            ),
          ])
          const current = stagedContent.get(spaceKey)
          if (current !== undefined && current.key === key) {
            current.holders += 1
            return { staged: current, creator: false as const }
          }
          const made: StagedContent = {
            key,
            root: path.join(
              input.directory,
              `${STAGED_CONTENT_PREFIX}${key.slice(0, 16)}-${yield* crypto.randomUUIDv4}`,
            ),
            ready: yield* Deferred.make<void, unknown>(),
            holders: 1,
          }
          stagedContent.set(spaceKey, made)
          if (current !== undefined)
            if (current.holders === 0)
              yield* fileSystem
                .remove(current.root, { recursive: true, force: true })
                .pipe(Effect.ignore)
            else retiredStagedContent.add(current)
          const known = new Set([
            ...[...stagedContent.values()].map((staged) => staged.root),
            ...[...retiredStagedContent].map((staged) => staged.root),
          ])
          yield* fileSystem.readDirectory(input.directory).pipe(
            Effect.flatMap((names) =>
              Effect.forEach(
                names.filter(
                  (name) =>
                    name.startsWith(STAGED_CONTENT_PREFIX) &&
                    !known.has(path.join(input.directory, name)),
                ),
                (name) =>
                  fileSystem.remove(path.join(input.directory, name), {
                    recursive: true,
                    force: true,
                  }),
                { discard: true },
              ),
            ),
            Effect.ignore,
          )
          return { staged: made, creator: true as const }
        })
      return WorkspaceProviderService.of({
        prepare: (prepareInput) =>
          Effect.gen(function* () {
            const path = yield* Path
            const space = prepareInput.space
            const runId = prepareInput.init.attempt.attemptId
            const runnerInput = sandboxRunInputFromRunnerSessionInput(
              prepareInput.init,
            )
            const effectiveSpaceConfig =
              spaceRuntime.resolveEffectiveSpaceConfig({
                spaceId: space.id,
              })
            const validateAdditionalMounts = hostPaths.validateAdditionalMounts
            const temporaryMounts = runnerInput.temporaryAdditionalMounts ?? []
            const taskMounts =
              prepareInput.ownerPrincipal.kind !== "collective"
                ? resolveExternalMountsForRunner({
                    mounts: temporaryMounts,
                    groupName: space.displayName || space.slug,
                    effectivePathMode: "host",
                    validateAdditionalMounts,
                  })
                : yield* Effect.gen(function* () {
                    if (
                      Option.isNone(workspaceAuthority) ||
                      runnerInput.effectiveSkillManifest.schemaVersion !==
                        EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION_V2 ||
                      !ownerPrincipalRefsEqual(
                        prepareInput.ownerPrincipal,
                        runnerInput.effectiveSkillManifest.ownerScope
                          .ownerPrincipal,
                      )
                    )
                      return yield* Effect.fail(
                        new Error(
                          "Collective workspace mounts require the exact Task's owner and admitted workspace grants.",
                        ),
                      )
                    const attempt = prepareInput.init.attempt
                    const grants = yield* workspaceAuthority.value.listGrants({
                      personId: input.personId,
                      spaceId: input.spaceId,
                      threadId: attempt.execution.rootRef.taskId,
                      runId: attempt.attemptId,
                      scope: "run",
                      status: "active",
                    })
                    return yield* Effect.forEach(temporaryMounts, (mount) =>
                      Effect.gen(function* () {
                        const hostPath = path.resolve(mount.hostPath)
                        const targetPath = mount.targetPath ?? hostPath
                        const readonly = mount.readonly ?? false
                        const granted = grants.some(
                          (grant) =>
                            grant.producerKind === "core" &&
                            grant.producerId === "sandbox_run_input" &&
                            (grant.sourceKind === "folder_workspace" ||
                              (grant.sourceKind === "system_workspace_extra" &&
                                grant.sourceId === attempt.taskId)) &&
                            path.resolve(grant.hostPath) === hostPath &&
                            (grant.targetPath ?? grant.canonicalHostPath) ===
                              targetPath &&
                            (readonly || grant.accessMode === "readwrite"),
                        )
                        if (!granted)
                          return yield* Effect.fail(
                            new Error(
                              "Collective workspace mount does not match this Attempt's host-issued resource grant.",
                            ),
                          )
                        return {
                          hostPath,
                          targetPath,
                          readonly,
                          ...(mount.source === undefined
                            ? {}
                            : { source: mount.source }),
                        }
                      }),
                    )
                  })
            const providerMounts = resolveProviderMountsForRunner({
              mounts: runnerInput.providerMounts,
              groupName: space.displayName || space.slug,
              effectivePathMode: "host",
              validateAdditionalMounts,
            })
            const pluginMounts = resolvePluginMountsForRunner({
              mounts: runnerInput.pluginMounts,
              groupName: space.displayName || space.slug,
              effectivePathMode: "host",
              validateAdditionalMounts,
            })
            const externalMounts = mergeRunnerExternalMounts([
              resolveExternalMountsForRunner({
                mounts: [...(effectiveSpaceConfig.additionalMounts ?? [])],
                groupName: space.displayName || space.slug,
                effectivePathMode: "host",
                validateAdditionalMounts,
              }),
              taskMounts,
              providerMounts.externalMounts,
              pluginMounts,
            ])
            const exchangeInput = {
              personId: space.personId,
              spaceId: space.id,
              runId,
            }
            const workspaceLayout = spaceRuntime.resolveWorkspaceLayout({
              spaceId: space.id,
            })
            const taskTemporaryDir = sandboxTaskTemporaryHostDir(runnerInput)
            if (taskTemporaryDir === null)
              return yield* Effect.fail(
                new Error(
                  `Attempt ${runnerInput.attemptId ?? runnerInput.runId} has no Task temporary directory.`,
                ),
              )
            const folderExecutionDirectory =
              runnerInput.folderExecutionDirectory
            const gatewayOwnedFolderCwd =
              folderExecutionDirectory?.kind === "task_folder" ||
              (folderExecutionDirectory?.kind === "folder_workspace" &&
                folderExecutionDirectory.mounts.every(
                  (mount) => mount.placement === "on_disk",
                ))
                ? sandboxFolderExecutionHostCwd(runnerInput)
                : null
            const workingDirectory =
              gatewayOwnedFolderCwd ?? workspaceLayout.primaryWorkspaceRoot
            const preparedWorkspace = yield* prepareAttemptWorkspaceProjection({
              path,
              workspaceMaterialization: prepareInput.workspaceMaterialization,
              workspaceIsolationOwner:
                prepareInput.taskPlaceBinding.workspaceIsolationOwner,
              workspaceLayout: {
                ...workspaceLayout,
                ...(workingDirectory
                  ? { primaryWorkspaceRoot: workingDirectory }
                  : {}),
              },
              taskTemporaryDir,
              workspaceIsolation: folderExecutionDirectory
                ? null
                : runnerInput.workspaceIsolation,
              attemptId: runnerInput.attemptId,
            })
            if (!runnerInput.effectiveSkillManifest) {
              return yield* Effect.fail(
                new Error(
                  `Attempt ${runnerInput.attemptId ?? runnerInput.runId} has no committed effective skill manifest.`,
                ),
              )
            }
            if (
              runnerInput.effectiveSkillManifest.entries.length > 0 &&
              (!runnerInput.taskId || !runnerInput.attemptId)
            )
              return yield* Effect.fail(
                new Error(
                  "Prepared Skill projection requires exact Task and Attempt authority.",
                ),
              )
            const content = yield* requireFolderContent
            const skills = yield* skillsOf(
              runnerInput.effectiveSkillManifest,
              content,
            )
            const preparedSkillPackages = skills.packages
            const sharedSpaceThreadDir =
              yield* hostPaths.resolveSharedSpaceThreadDir({
                personId: space.personId,
                spaceId: space.id,
              })
            const workspaceHostPaths = yield* Effect.all({
              sharedDataUserDir: hostPaths.resolveSharedDataUserDir(
                space.personId,
              ),
              exchangeDir: hostPaths.resolveSpaceExchangePath(exchangeInput),
              ipcDir: hostPaths.resolveSpaceIpcPath({
                personId: space.personId,
                spaceId: space.id,
              }),
              ipcInputRootDir: hostPaths.resolveSpaceIpcInputPath({
                personId: space.personId,
                spaceId: space.id,
              }),
              runScopedIpcInputDir:
                hostPaths.resolveSpaceIpcInputPath(exchangeInput),
            })
            const skillsDigest = yield* preparedSkillsDigest(
              runnerInput.effectiveSkillManifest,
            )
            const runnerProjection =
              yield* RunnerWorkspaceProjectionService.use((service) =>
                service.projectHost({
                  workingDirectory:
                    workingDirectory ?? preparedWorkspace.workspacePrimaryDir,
                  runId: runnerInput.runId,
                  preparedWorkspace,
                  sharedThreadDir: sharedSpaceThreadDir,
                  sharedDataUserDir: workspaceHostPaths.sharedDataUserDir,
                  exchangeDir: workspaceHostPaths.exchangeDir,
                  ipcDir: workspaceHostPaths.ipcDir,
                  ipcInputRootDir: workspaceHostPaths.ipcInputRootDir,
                  runScopedIpcInputDir: workspaceHostPaths.runScopedIpcInputDir,
                  preparedSkillPackages,
                  skillManifestDigest: skillsDigest,
                  externalMounts,
                  workspaceProcessorHostDir: path.join(
                    sharedSpaceThreadDir,
                    ".outer",
                    "processor",
                  ),
                }),
              ).pipe(Effect.provide(RunnerWorkspaceProjectionServiceLive))
            const stagedMaterializations =
              prepareInput.workspaceMaterialization === "place"
                ? undefined
                : [
                    skills.processorWorkspaceInput,
                    ...(folderExecutionDirectory?.kind === "folder_workspace"
                      ? folderExecutionDirectory.mounts.flatMap((mount) =>
                          mount.placement === "copied_in"
                            ? [
                                mount.isolation.logicalInputs,
                                ...(mount.isolation.preparedCacheInputs ?? []),
                              ]
                            : [],
                        )
                      : []),
                  ]
            const contentDirectory = path.join(
              sharedSpaceThreadDir,
              ".outer",
              "folder-content",
            )
            yield* fileSystem.makeDirectory(contentDirectory, {
              recursive: true,
            })
            const stagedHold =
              stagedMaterializations === undefined
                ? undefined
                : yield* holdStagedContent({
                    directory: contentDirectory,
                    refs: folderContentDigests(stagedMaterializations),
                  })
            const staged = stagedHold?.staged
            const contentRoot =
              staged?.root ??
              path.join(
                contentDirectory,
                encodeURIComponent(prepareInput.init.attempt.attemptId),
              )
            const cleanupContentOnFailure = () =>
              staged === undefined
                ? fileSystem
                    .remove(contentRoot, { recursive: true, force: true })
                    .pipe(Effect.ignore)
                : Effect.suspend(() => {
                    if (
                      stagedHold?.creator &&
                      stagedContent.get(spaceKey) === staged
                    ) {
                      stagedContent.delete(spaceKey)
                    }
                    return letGoStaged(staged)
                  })
            yield* stagedHold === undefined || stagedHold.creator
              ? fileSystem
                  .makeDirectory(contentRoot, {
                    recursive: true,
                  })
                  .pipe(
                    Effect.onError((cause) =>
                      stagedHold?.creator
                        ? Deferred.failCause(
                            stagedHold.staged.ready,
                            cause,
                          ).pipe(
                            Effect.ignore,
                            Effect.andThen(cleanupContentOnFailure()),
                          )
                        : cleanupContentOnFailure(),
                    ),
                  )
              : Effect.void
            const executionBoundary = workspaceProviderExecutionBoundary({
              attemptId: prepareInput.init.attempt.attemptId,
              contentRoot,
              workspaceMaterialization: prepareInput.workspaceMaterialization,
              workspaceIsolationOwner:
                prepareInput.taskPlaceBinding.workspaceIsolationOwner,
              placeReadPaths: [
                ...(runnerInput.workspaceIsolation === null
                  ? []
                  : [
                      ...(workspaceLayout.primaryWorkspaceRoot
                        ? [workspaceLayout.primaryWorkspaceRoot]
                        : []),
                      ...(workspaceLayout.localWorkspaceRoot
                        ? [workspaceLayout.localWorkspaceRoot]
                        : []),
                      taskTemporaryDir,
                    ]),
                ...externalMounts.map((mount) => mount.hostPath),
              ],
              allowedReadPaths: [
                ...(workingDirectory ? [workingDirectory] : []),
                ...(workspaceLayout.primaryWorkspaceRoot
                  ? [workspaceLayout.primaryWorkspaceRoot]
                  : []),
                ...(workspaceLayout.localWorkspaceRoot
                  ? [workspaceLayout.localWorkspaceRoot]
                  : []),
                taskTemporaryDir,
                sharedSpaceThreadDir,
                ...externalMounts.map((mount) => mount.hostPath),
              ],
              allowedWritePaths: [
                ...(!folderExecutionDirectory && workingDirectory
                  ? [workingDirectory]
                  : []),
                ...(workspaceLayout.primaryWorkspaceRoot
                  ? [workspaceLayout.primaryWorkspaceRoot]
                  : []),
                ...(workspaceLayout.localWorkspaceRoot
                  ? [workspaceLayout.localWorkspaceRoot]
                  : []),
                taskTemporaryDir,
                sharedSpaceThreadDir,
              ],
            })
            return yield* Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const custody = yield* backend.acquire(executionBoundary)
                const releaseCustody = () => custody.release.pipe(Effect.ignore)
                const workspaceHostPathsForProvider = {
                  sharedDataUserDir: workspaceHostPaths.sharedDataUserDir,
                  sharedSpaceThreadDir,
                  taskTemporaryDir,
                  spaceExchangePath: workspaceHostPaths.exchangeDir,
                  spaceIpcPath: workspaceHostPaths.ipcDir,
                  spaceIpcInputPath: workspaceHostPaths.ipcInputRootDir,
                  runScopedIpcInputPath:
                    workspaceHostPaths.runScopedIpcInputDir,
                  processorWorkspaceInput: skills.processorWorkspaceInput,
                }
                if (
                  stagedMaterializations !== undefined &&
                  stagedHold !== undefined
                ) {
                  if (stagedHold.creator) {
                    yield* stageFolderContent({
                      content,
                      contentRoot,
                      materializations: stagedMaterializations,
                    }).pipe(
                      Effect.tap(() =>
                        Deferred.succeed(stagedHold.staged.ready, undefined),
                      ),
                      Effect.onError((cause) =>
                        Deferred.failCause(stagedHold.staged.ready, cause).pipe(
                          Effect.ignore,
                          Effect.andThen(releaseCustody()),
                        ),
                      ),
                    )
                  } else {
                    yield* restore(
                      Deferred.await(stagedHold.staged.ready),
                    ).pipe(Effect.onError(() => releaseCustody()))
                  }
                }
                Object.assign(workspaceHostPathsForProvider, {
                  runtimeSandboxAuthPath: yield* hostAuth
                    .resolveRuntimeSandboxAuthPath(space.personId)
                    .pipe(Effect.onError(() => releaseCustody())),
                })
                const held = gatewayHeldCapabilitiesOf(prepareInput.init)
                const prepare = backend
                  .prepare(
                    {
                      ...prepareInput,
                      init: withoutGatewayHeldCapabilities(prepareInput.init),
                      metadata: {
                        ...prepareInput.metadata,
                        workspaceHost: {
                          folderContentRoot: contentRoot,
                          effectiveSpaceConfig,
                          workspaceLayout,
                          preparedWorkspace,
                          runnerProjection,
                          paths: workspaceHostPathsForProvider,
                          runtimeSettings: hostPaths.resolveRuntimeSettings(),
                          resolvedProviderMounts: providerMounts.resolvedMounts,
                          externalMounts,
                        },
                      },
                    },
                    executionBoundary,
                  )
                  .pipe(
                    Effect.map((prepared) =>
                      withGatewayHeldCapabilities(prepared, held),
                    ),
                  )
                const prepared = yield* restore(
                  prepare.pipe(
                    Effect.tap((prepared) =>
                      ingestFolderContent({
                        content,
                        contentRoot,
                        materializations: [
                          ...(prepared.placeWorkspaceInputs ?? []),
                          ...(prepared.logicalWorkspaceInputs ?? []).map(
                            (workspace) => workspace.materializations,
                          ),
                        ],
                      }),
                    ),
                  ),
                ).pipe(Effect.onError(() => releaseCustody()))
                const accepted = yield* Ref.modify(
                  providerCustodies,
                  (current) => {
                    if (current.has(prepared.lease.leaseId)) {
                      return [false, current] as const
                    }
                    const next = new Map(current)
                    next.set(prepared.lease.leaseId, {
                      executionBoundary,
                      lease: custody,
                      contentRoot,
                      staged,
                    })
                    return [true, next] as const
                  },
                )
                if (!accepted) {
                  yield* releaseCustody()
                  return yield* Effect.fail(
                    new Error(
                      `Workspace lease ${prepared.lease.leaseId} was prepared more than once.`,
                    ),
                  )
                }
                return yield* withDeliveredSkills({
                  prepared,
                  workspaceMaterialization:
                    prepareInput.workspaceMaterialization,
                  skills: skills.processorWorkspaceInput,
                  runnerDirectories: runnerProjection.runnerDirectories,
                }).pipe(
                  Effect.onError(() =>
                    Ref.update(providerCustodies, (current) => {
                      const next = new Map(current)
                      next.delete(prepared.lease.leaseId)
                      return next
                    }).pipe(Effect.andThen(releaseCustody())),
                  ),
                )
              }),
            ).pipe(Effect.onError(() => cleanupContentOnFailure()))
          }).pipe(
            Effect.provide(BunPath.layer),
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError((cause) =>
              cause instanceof Error
                ? cause
                : new Error(messageFromUnknown(cause)),
            ),
          ),
        release: (releaseInput) =>
          requireProviderCustody(releaseInput.prepared.lease.leaseId).pipe(
            Effect.flatMap((custody) =>
              backend
                .release(
                  {
                    ...releaseInput,
                    prepared: preparedForProvider(releaseInput.prepared),
                  },
                  custody.executionBoundary,
                )
                .pipe(
                  Effect.ensuring(
                    Ref.update(providerCustodies, (current) => {
                      const next = new Map(current)
                      next.delete(releaseInput.prepared.lease.leaseId)
                      return next
                    }).pipe(
                      Effect.andThen(custody.lease.release),
                      Effect.andThen(
                        custody.staged === undefined
                          ? fileSystem
                              .remove(custody.contentRoot, {
                                recursive: true,
                                force: true,
                              })
                              .pipe(Effect.ignore)
                          : letGoStaged(custody.staged),
                      ),
                    ),
                  ),
                ),
            ),
            Effect.ignore,
            Effect.asVoid,
          ),
      })
    }),
  )
}
