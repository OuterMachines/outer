import crypto from "node:crypto"
import os from "node:os"

import * as BunPath from "@effect/platform-bun/BunPath"
import { EXECUTION_WORKSPACE_LEASE_SCHEMA_VERSION } from "@outer/gate/contracts/execution-host"
import { RunnerProviderMountLifecycleSchema } from "@outer/invocation-runtime-protocol"
import { Config, Effect, Schema } from "effect"
import { Path } from "effect/Path"
import { executableHostReadPaths } from "#services/sandbox/executable-host-read-paths"
import {
  type SandboxRunInput,
  sandboxFolderExecutionHostCwd,
  sandboxFolderExecutionHostMounts,
} from "#services/sandbox/protocol"
import {
  buildRunnerSessionInput,
  sandboxRunInputFromRunnerSessionInput,
} from "#services/sandbox/runner-session-input"
import { RunnerWorkspaceProjectionSchema } from "#services/sandbox/runner-workspace-projection"
import { rewriteSandboxInputForHostRun } from "#services/sandbox/runtime-helpers"
import {
  preparedWorkspaceRun,
  type WorkspaceProviderPrepareInput,
} from "#services/sandbox/workspace-provider"

const MACOS_SH_SELECTION = "/private/var/select/sh"

const HostFolderWorkspaceMetadataSchema = Schema.Struct({
  workspaceHost: Schema.Struct({
    preparedWorkspace: Schema.Struct({
      workspacePrimaryDir: Schema.String,
      workspaceLocalDir: Schema.optional(Schema.String),
      workspaceExtraDir: Schema.String,
      scratchWorkspaceRoot: Schema.optional(Schema.String),
    }),
    runnerProjection: RunnerWorkspaceProjectionSchema,
    resolvedProviderMounts: Schema.Array(
      Schema.Struct({
        providerId: Schema.String,
        key: Schema.String,
        hostPath: Schema.String,
        path: Schema.String,
        readonly: Schema.Boolean,
        lifecycle: RunnerProviderMountLifecycleSchema,
        source: Schema.Literals(["managed", "external"]),
      }),
    ),
    externalMounts: Schema.Array(
      Schema.Struct({
        hostPath: Schema.String,
        targetPath: Schema.String,
        readonly: Schema.Boolean,
        source: Schema.optional(
          Schema.Literals(["user", "external_directory"]),
        ),
      }),
    ),
  }),
})

const workspaceHostMetadata = (
  metadata: WorkspaceProviderPrepareInput["metadata"],
) =>
  Schema.decodeUnknownEffect(HostFolderWorkspaceMetadataSchema)(metadata).pipe(
    Effect.map((decoded) => decoded.workspaceHost),
    Effect.mapError(
      () =>
        new Error(
          "A workspace on this computer is prepared only from host-resolved workspace metadata.",
        ),
    ),
  )

function workspaceFingerprint(value: Schema.Json): `sha256:${string}` {
  return `sha256:${crypto
    .createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")}`
}

function uniquePaths(paths: ReadonlyArray<string | undefined>) {
  return [
    ...new Set(paths.filter((path): path is string => Boolean(path?.trim()))),
  ]
}

function onDiskFolderMounts(input: SandboxRunInput) {
  const directory = input.folderExecutionDirectory
  if (!directory || directory.kind !== "folder_workspace") return []
  return sandboxFolderExecutionHostMounts(input).flatMap((hostMount) => {
    const authorityMount = directory.mounts.find(
      (candidate) => candidate.folderId === hostMount.folderId,
    )
    return authorityMount?.placement === "on_disk"
      ? [
          {
            ...hostMount,
            access: authorityMount.access,
            readView: authorityMount.readView,
            sharedWritePaths: authorityMount.sharedWritePaths,
            taskFolder: authorityMount.taskFolder,
            ownFiles: authorityMount.ownFiles,
            accountFiles: authorityMount.accountFiles,
          },
        ]
      : []
  })
}

export function prepareHostFolderWorkspace(input: {
  readonly providerId: string
  readonly prepareInput: WorkspaceProviderPrepareInput
}) {
  const prepareInput = input.prepareInput
  return Effect.gen(function* () {
    if (
      prepareInput.taskPlaceBinding.workspaceIsolationOwner !== "folder_owned"
    ) {
      return yield* Effect.fail(
        new Error(
          "A workspace on this computer is prepared only for a Task binding that assigns folder-owned isolation.",
        ),
      )
    }
    const path = yield* Path
    const host = yield* workspaceHostMetadata(prepareInput.metadata)
    const runnerInput = sandboxRunInputFromRunnerSessionInput(prepareInput.init)
    const folderExecutionDirectory = runnerInput.folderExecutionDirectory
    const preparedWorkspace = host.preparedWorkspace
    const projection = host.runnerProjection
    const executionCwd =
      sandboxFolderExecutionHostCwd(runnerInput) ??
      preparedWorkspace.workspacePrimaryDir
    const hostHome =
      (yield* Config.String("HOME").pipe(Config.withDefault(""))).trim() ||
      os.homedir()
    const runtimeInput = rewriteSandboxInputForHostRun({
      ...runnerInput,
      hostHomeDirectory: runnerInput.hostHomeDirectory || hostHome,
      sandboxHomeDirectory: runnerInput.sandboxHomeDirectory || hostHome,
      runnerDirectories: {
        ...projection.runnerDirectories,
        workspacePrimaryDir: executionCwd,
      },
      resolvedProviderMounts: [...host.resolvedProviderMounts],
      externalMounts: [...host.externalMounts],
    })
    const materializedInput = {
      ...runtimeInput,
      mountedPaths: projection.mountedPaths.map((mount) =>
        mount.source === "workspace_primary"
          ? { ...mount, targetPath: mount.hostPath }
          : mount,
      ),
    }
    const attempt = prepareInput.init.attempt
    const preparedInit = yield* buildRunnerSessionInput({
      attempt: {
        taskId: attempt.taskId,
        attemptId: attempt.attemptId,
        runtimeInventoryRevision: attempt.runtimeInventoryRevision,
        execution: attempt.execution,
        deadlineAt: attempt.deadlineAt,
        runtimePackBinding: attempt.runtimePackBinding,
        createdAt: attempt.createdAt,
        authorityRefs: attempt.execution.authorityRefs,
        evidenceRefs: attempt.evidenceRefs,
      },
      runInput: materializedInput,
    }).pipe(Effect.mapError((cause) => new Error(cause.message)))
    const rootTargets = (
      [
        [preparedWorkspace.workspacePrimaryDir, "/workspace/data"],
        [preparedWorkspace.workspaceLocalDir, "/workspace/space-local"],
        [preparedWorkspace.workspaceExtraDir, "/workspace/extra"],
        [
          projection.runnerDirectories.workspaceProcessorDir,
          "/workspace/processor",
        ],
        [projection.runnerDirectories.exchangeDir, "/outer/exchange"],
        [projection.runnerDirectories.ipcDir, "/outer/ipc"],
      ] as const
    ).flatMap(([hostPath, targetPath]) =>
      hostPath?.trim() ? [{ hostPath, targetPath }] : [],
    )
    const hostRootMounts = rootTargets
      .filter(
        (root, index) =>
          rootTargets.findIndex((other) => other.hostPath === root.hostPath) ===
          index,
      )
      .map((root) => ({ ...root, access: "read_write" as const }))
    const hostRoots = hostRootMounts.map((mount) => mount.hostPath)
    const folderMounts =
      folderExecutionDirectory?.kind === "folder_workspace"
        ? onDiskFolderMounts(runtimeInput)
        : []
    const runnerFolder =
      folderExecutionDirectory?.kind === "task_folder"
        ? folderExecutionDirectory
        : undefined
    const taskFolders = uniquePaths([
      ...folderMounts.map((mount) => mount.taskFolder),
      runnerFolder?.taskFolder,
    ])
    const readViews = folderMounts.flatMap((mount) =>
      mount.access === "read_only" &&
      !mount.readView.startsWith(`${mount.taskFolder}/`)
        ? [mount.readView]
        : [],
    )
    const ownFiles = uniquePaths([
      ...folderMounts.map((mount) => mount.ownFiles),
      runnerFolder?.ownFiles,
    ])
    const allowedReadPaths = uniquePaths([
      ...hostRoots,
      ...taskFolders,
      ...ownFiles,
      ...readViews,
      ...folderMounts.flatMap((mount) =>
        mount.accountFiles === undefined ? [] : [mount.accountFiles],
      ),
      ...executableHostReadPaths(path, runtimeInput),
      ...(process.platform === "darwin" ? [MACOS_SH_SELECTION] : []),
    ])
    const hostMounts = [
      ...hostRootMounts,
      ...folderMounts.map(({ hostPath, targetPath, access }) => ({
        hostPath,
        targetPath,
        access,
      })),
    ]
    const issuedAt = new Date().toISOString()
    const expiresAt = new Date(Date.now() + 60 * 60 * 1_000).toISOString()
    const leaseBody = {
      schemaVersion: EXECUTION_WORKSPACE_LEASE_SCHEMA_VERSION,
      leaseId: `workspace-lease:${crypto.randomUUID()}`,
      generation: 1,
      ownerPrincipal: prepareInput.ownerPrincipal,
      spaceId: prepareInput.space.slug,
      providerId: input.providerId,
      providerFingerprint: workspaceFingerprint({
        providerId: input.providerId,
        version: 1,
      }),
      workspaceKind: "real_files" as const,
      roots: hostMounts.map((mount) => ({
        folderRef: `workspace-root:${workspaceFingerprint({
          hostPath: mount.hostPath,
          targetPath: mount.targetPath,
        }).slice(7)}`,
        targetPath: mount.targetPath,
        access: mount.access,
      })),
      locusAffinity: { kind: "any_compatible" as const },
      compatibleConfinementClasses: [
        "kernel_confined" as const,
        "unconfined" as const,
      ],
      issuedAt,
      expiresAt,
    }
    return preparedWorkspaceRun({
      init: preparedInit,
      lease: {
        ...leaseBody,
        leaseFingerprint: workspaceFingerprint(leaseBody),
      },
      workspaceIsolationOwner: "folder_owned",
      hostBinding: {
        cwd: executionCwd,
        allowedReadPaths,
        allowedWritePaths: uniquePaths([
          ...hostRoots,
          ...taskFolders,
          ...ownFiles,
          ...folderMounts.flatMap((mount) =>
            mount.access === "read_write" ? mount.sharedWritePaths : [],
          ),
        ]),
        allowedExecutablePaths: [
          ...hostRoots,
          ...taskFolders,
          ...readViews,
          "/bin",
          "/usr/bin",
          "/usr/local/bin",
          "/opt/homebrew/bin",
        ],
        mounts: hostMounts,
        environment: {
          HOME: preparedWorkspace.workspaceExtraDir,
          TMPDIR: preparedWorkspace.workspaceExtraDir,
          TMP: preparedWorkspace.workspaceExtraDir,
          TEMP: preparedWorkspace.workspaceExtraDir,
          TZ: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        },
      },
      providerState: {
        scratchWorkspaceRoot: preparedWorkspace.scratchWorkspaceRoot,
      },
    })
  }).pipe(Effect.provide(BunPath.layer))
}
