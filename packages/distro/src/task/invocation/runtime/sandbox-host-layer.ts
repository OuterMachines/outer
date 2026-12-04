import type { SpaceRuntimeContextKey } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { badArgument } from "effect/PlatformError"
import { sha256Hex } from "#outer/crypto/hash"
import type { GatewayRuntimePlan, GatewaySpace } from "@outer/gate"
import { type SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { RuntimeExecutable } from "@outer/services/runtime-executable"
import {
  WorkspaceAuthorityService,
  type WorkspaceAuthorityServiceApi,
} from "@outer/services/workspace"
import {
  SandboxExecutionControlService,
  SandboxHostAuthService,
  SandboxHostPathsService,
  SandboxHostSpaceRuntimeService,
  type SandboxHostSpaceConfig,
} from "@outer/services/sandbox"
import type { RuntimeSecretStoreServiceApi } from "@outer/services/secret-store"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Context as EffectContext, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { type LegacyAuthRemediationServiceApi } from "#outer/credentials/legacy-auth-remediation"
import { runtimeExecutablePlatformLayer } from "#outer/runtime-executable/platform"
import { resolvedSpaceCompositionFromManifest } from "#outer/spaces/space-composition"
import type { OuterUsersRepositoryApi } from "#outer/users/repository"
import {
  materializeProcessorRunnerAuthProfile,
  removeProcessorRunnerAuthProfile,
} from "#outer/task/invocation/runtime/processor-auth-materialization"
import {
  runtimeModel,
  runtimeSettings,
} from "#outer/task/invocation/runtime/sandbox-runtime-config"
import { readEffectiveSkillManifestPackages } from "#outer/task/invocation/effective-skill-manifest"
import {
  resolveInvocationRuntimeSpawnSpec,
  resolveWorkspaceInvocationRuntimePackageDir,
} from "#outer/task/invocation/runtime/invocation-runtime-spawn"
import {
  listSharedSpaceThreadDirsWithServices,
  runtimeRoots,
  sharedDataUserDir,
  sharedSpaceThreadDir,
  spaceExchangePath,
  spaceIpcInputPath,
  spaceIpcPath,
  threadUploadStorage,
} from "#outer/task/invocation/runtime/runtime-file-paths"
import { EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION_V2 } from "@outer/gate/contracts/prepared-skill"
import * as Crypto from "@outer/utils/crypto"

type SandboxHostLayerInput = {
  readonly users: OuterUsersRepositoryApi
  readonly plan: GatewayRuntimePlan
  readonly personId: string
  readonly space: GatewaySpace
  readonly providerIds: ReadonlySet<string>
}

type MakeSandboxHostContextInput = SandboxHostLayerInput & {
  readonly workspaceAuthority?: WorkspaceAuthorityServiceApi
  readonly collectiveScope?: NonNullable<
    SpaceRuntimeContextKey["collectiveTask"]
  >
  readonly database: SqliteGatewayDatabaseService
  readonly secretStore: RuntimeSecretStoreServiceApi
  readonly legacyAuthRemediation: LegacyAuthRemediationServiceApi
  readonly runtimeRoots?: ReturnType<typeof runtimeRoots>
  readonly workspaceRoot?: string
}

export function makeSandboxHostContext(input: MakeSandboxHostContextInput) {
  return Effect.gen(function* () {
    const pathApi = yield* Path
    const fileSystem = yield* FileSystem
    const crypto = yield* Crypto.Crypto
    const runtimeExecutable = yield* RuntimeExecutable
    const currentFile = yield* pathApi.fromFileUrl(new URL(import.meta.url))
    const workspacePackageDir = resolveWorkspaceInvocationRuntimePackageDir({
      path: pathApi,
      currentFile,
    })
    const workspacePackageExists = yield* fileSystem.exists(
      pathApi.join(workspacePackageDir, "package.json"),
    )
    const roots = input.runtimeRoots ?? runtimeRoots(pathApi)
    const workspaceRoot = input.collectiveScope
      ? undefined
      : input.workspaceRoot?.trim()
    yield* input.legacyAuthRemediation.remediateBeforeTaskAdmission({
      dataRoot: roots.dataRoot,
    })
    if (workspaceRoot)
      yield* fileSystem.makeDirectory(workspaceRoot, {
        recursive: true,
      })
    const sharedSpaceThreadDirs = input.collectiveScope
      ? []
      : yield* listSharedSpaceThreadDirsWithServices({
          fileSystem,
          path: pathApi,
          dataRoot: roots.dataRoot,
        })
    const findSpace = (spaceId: string) =>
      input.plan.spaceModules.find((module) => module.space.id === spaceId) ??
      (input.space.space.id === spaceId ? input.space : undefined)
    const spawnSpec = yield* resolveInvocationRuntimeSpawnSpec({
      runtimeExecutable,
      path: pathApi,
      currentFile,
      workspacePackageExists,
    })

    const hostContext = EffectContext.make(
      SandboxHostSpaceRuntimeService,
      SandboxHostSpaceRuntimeService.of({
        createRuntime: () => ({
          dispose() {},
          resolveEffectiveSpaceConfig: ({ spaceId }) => {
            const space = findSpace(spaceId)
            if (!space) return {}
            const config: SandboxHostSpaceConfig = {}
            const model = runtimeModel(space)
            if (model) config.model = model
            return config
          },
          resolveWorkspaceLayout: ({ spaceId }) => {
            const space = findSpace(spaceId)
            const composition = resolvedSpaceCompositionFromManifest(
              space?.space.manifest,
            )
            const workspaceMode =
              composition.workspace?.mode === "isolated" ? "isolated" : "shared"
            return {
              workspaceMode,
              ...(workspaceRoot ? { primaryWorkspaceRoot: workspaceRoot } : {}),
            }
          },
        }),
      }),
    ).pipe(
      EffectContext.add(
        SandboxHostPathsService,
        SandboxHostPathsService.of({
          resolveThreadUploadStorage: (storageInput) =>
            threadUploadStorage({
              ...storageInput,
              path: pathApi,
              dataRoot: roots.dataRoot,
            }),
          resolveSandboxLogsDir: (space) =>
            sharedSpaceThreadDir({
              path: pathApi,
              dataRoot: roots.dataRoot,
              personId: space.personId,
              spaceId: space.id,
            }).pipe(Effect.map((threadDir) => pathApi.join(threadDir, "logs"))),
          resolveSharedDataUserDir: (personId) =>
            sharedDataUserDir({
              path: pathApi,
              dataRoot: roots.dataRoot,
              personId,
            }),
          listSharedSpaceThreadDirs: () => sharedSpaceThreadDirs,
          resolveSharedSpaceThreadDir: (spaceInput) =>
            sharedSpaceThreadDir({
              ...spaceInput,
              path: pathApi,
              dataRoot: roots.dataRoot,
            }),
          resolveSpaceExchangePath: (spaceInput) =>
            spaceExchangePath({
              ...spaceInput,
              path: pathApi,
              dataRoot: roots.dataRoot,
            }),
          resolveSpaceIpcPath: (spaceInput) =>
            spaceIpcPath({
              ...spaceInput,
              path: pathApi,
              dataRoot: roots.dataRoot,
            }),
          resolveSpaceIpcInputPath: (spaceInput) =>
            spaceIpcInputPath({
              ...spaceInput,
              path: pathApi,
              dataRoot: roots.dataRoot,
            }),
          resolveInvocationRuntimeSpawnSpec: () => spawnSpec,
          resolvePreparedSkillPackagesForAttempt: ({ manifest }) =>
            readEffectiveSkillManifestPackages(manifest).pipe(
              Effect.map((packages) =>
                packages.map(({ entry, members }) => ({
                  skillId: entry.preparedSkill.skillId,
                  preparedIdentity: entry.preparedSkill.identity,
                  packageFingerprint: entry.preparedSkill.package.fingerprint,
                  members: members.map((member) => ({
                    path: member.path,
                    contentAddress: member.contentAddress,
                    bytes: member.bytes,
                    ...(member.executable === true
                      ? { executable: true as const }
                      : {}),
                  })),
                })),
              ),
              Effect.provideService(Crypto.Crypto, crypto),
            ),
          validateAdditionalMounts: (mounts) =>
            mounts.map((mount) => ({
              hostPath: pathApi.resolve(mount.hostPath),
              targetPath: mount.targetPath ?? pathApi.resolve(mount.hostPath),
              readonly: mount.readonly ?? false,
              ...(mount.source ? { source: mount.source } : {}),
            })),
          resolveRuntimeSettings: runtimeSettings,
        }),
      ),
      EffectContext.add(
        SandboxHostAuthService,
        SandboxHostAuthService.of({
          resolveRuntimeSandboxAuthPath: (personId) =>
            sharedDataUserDir({
              path: pathApi,
              dataRoot: roots.dataRoot,
              personId,
            }).pipe(
              Effect.map((sharedUserDir) =>
                pathApi.join(sharedUserDir, "shared-auth", "auth.json"),
              ),
            ),
          syncPrimaryAuthToSandboxAuth: (personId, runtimeAuthPath) =>
            materializeProcessorRunnerAuthProfile({
              fileSystem,
              path: pathApi,
              users: input.users,
              personId,
              providerIds: input.providerIds,
              sharedAuthDir: pathApi.dirname(runtimeAuthPath),
            }),
          syncSandboxAuthToPrimary: (_userId, runtimeAuthPath) =>
            removeProcessorRunnerAuthProfile({
              fileSystem,
              filePath: runtimeAuthPath,
            }),
        }),
      ),
      EffectContext.add(
        SandboxExecutionControlService,
        SandboxExecutionControlService.of({
          requestStop: (stopInput) =>
            Effect.runPromise(
              stopInput.handle.process
                .kill({
                  killSignal: "SIGTERM",
                  forceKillAfter: `${stopInput.graceMs ?? 2_000} millis`,
                })
                .pipe(Effect.ignore),
            ),
        }),
      ),
    )
    const workspaceContext =
      input.workspaceAuthority === undefined
        ? hostContext
        : EffectContext.add(
            hostContext,
            WorkspaceAuthorityService,
            input.workspaceAuthority,
          )
    if (!input.collectiveScope) return workspaceContext
    const scope = input.collectiveScope
    const ownerRoot = pathApi.join(
      roots.dataRoot,
      "collective-runtime",
      encodeURIComponent(scope.spaceId),
    )
    const unavailable = (method: string) =>
      Effect.fail(
        badArgument({
          module: "CollectiveSandboxHost",
          method,
          description:
            "Collective sandbox input must retain its exact Task actor and owner Space; private member resources are not owner authority.",
        }),
      )
    const directory = (
      request: { readonly personId: string; readonly spaceId?: string },
      suffix: string,
    ) =>
      request.personId === input.personId &&
      (!request.spaceId || request.spaceId === input.space.space.id)
        ? fileSystem
            .makeDirectory(pathApi.join(ownerRoot, suffix), { recursive: true })
            .pipe(Effect.as(pathApi.join(ownerRoot, suffix)))
        : unavailable("resolveOwnerRuntimeDirectory")
    const scopedPath = (
      request: {
        readonly personId: string
        readonly spaceId: string
        readonly runId?: string
      },
      suffix: string,
    ) =>
      Effect.gen(function* () {
        const root = yield* directory(request, suffix)
        if (!request.runId) return root
        const key = yield* sha256Hex([scope.taskId, request.runId]).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
        )
        const path = pathApi.join(root, key)
        yield* fileSystem.makeDirectory(path, { recursive: true })
        return path
      })
    const originalPaths = EffectContext.get(
      hostContext,
      SandboxHostPathsService,
    )
    return workspaceContext.pipe(
      EffectContext.add(
        SandboxHostPathsService,
        SandboxHostPathsService.of({
          ...originalPaths,
          resolveThreadUploadStorage: (request) =>
            Effect.gen(function* () {
              const root = yield* directory(request, "uploads")
              const key = yield* sha256Hex([
                scope.taskId,
                request.threadId,
              ]).pipe(Effect.provideService(Crypto.Crypto, crypto))
              const hostDir = pathApi.join(root, key)
              yield* fileSystem.makeDirectory(hostDir, { recursive: true })
              return { hostDir, canonicalDir: hostDir }
            }),
          resolveSandboxLogsDir: (request) =>
            directory(
              { personId: request.personId, spaceId: request.id },
              "logs",
            ),
          resolveSharedDataUserDir: (personId) =>
            directory({ personId }, "data"),
          listSharedSpaceThreadDirs: () => [],
          resolveSharedSpaceThreadDir: (request) =>
            directory(request, "threads"),
          resolveSpaceExchangePath: (request) =>
            scopedPath(request, "exchange"),
          resolveSpaceIpcPath: (request) => directory(request, "ipc"),
          resolveSpaceIpcInputPath: (request) =>
            scopedPath(request, "ipc-input"),
          resolvePreparedSkillPackagesForAttempt: ({ manifest }) => {
            if (
              manifest.schemaVersion !==
                EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION_V2 ||
              !ownerPrincipalRefsEqual(
                manifest.ownerScope.ownerPrincipal,
                scope.ownerPrincipal,
              ) ||
              manifest.ownerScope.spaceId !== scope.spaceId ||
              manifest.ownerScope.declarationDigest !== scope.declarationDigest
            )
              return Effect.fail(
                new Error(
                  "Collective sandbox Skill packages require the exact owner Space manifest.",
                ),
              )
            return originalPaths.resolvePreparedSkillPackagesForAttempt({
              manifest,
            })
          },
          validateAdditionalMounts: (mounts, groupName, options) => {
            if (mounts.length > 0)
              throw new Error(
                "Collective sandbox additional mounts require explicit owner folder custody.",
              )
            return originalPaths.validateAdditionalMounts(
              mounts,
              groupName,
              options,
            )
          },
        }),
      ),
      EffectContext.add(
        SandboxHostAuthService,
        SandboxHostAuthService.of({
          resolveRuntimeSandboxAuthPath: () =>
            unavailable("resolveRuntimeSandboxAuthPath"),
          syncPrimaryAuthToSandboxAuth: () =>
            Effect.fail(
              new Error(
                "Collective runtime credentials require an explicit owner credential grant.",
              ),
            ),
          syncSandboxAuthToPrimary: () =>
            Effect.fail(
              new Error(
                "Collective runtime credentials cannot be written into a member's private account.",
              ),
            ),
        }),
      ),
    )
  }).pipe(
    Effect.provide(runtimeExecutablePlatformLayer),
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
  )
}

type SandboxHostContext = Effect.Success<
  ReturnType<typeof makeSandboxHostContext>
>

export function sandboxHostLayerFromContext(context: SandboxHostContext) {
  return Layer.succeedContext(context)
}
