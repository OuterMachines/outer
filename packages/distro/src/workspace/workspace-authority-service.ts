import {
  type WorkspaceAccessGrant,
  WorkspaceAccessGrantCreateInputSchema,
  type WorkspaceAccessMode,
  type WorkspaceEffectiveAccessRoot,
  WorkspaceEffectiveStateSchema,
  type WorkspaceGrantListInput,
  WorkspaceGrantListInputSchema,
  WorkspaceGrantRevokeInputSchema,
  type WorkspaceResolveInput,
  WorkspaceResolveInputSchema,
  type WorkspaceServiceError,
  WorkspaceServiceErrorSchema,
} from "@outer/gate/contracts/workspace"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import { Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { OuterWorkspaceRepository } from "#outer/workspace/repository"

const decodeGrantCreateInput = Schema.decodeUnknownSync(
  WorkspaceAccessGrantCreateInputSchema,
)
const decodeGrantListInput = Schema.decodeUnknownSync(
  WorkspaceGrantListInputSchema,
)
const decodeGrantRevokeInput = Schema.decodeUnknownSync(
  WorkspaceGrantRevokeInputSchema,
)
const decodeResolveInput = Schema.decodeUnknownSync(WorkspaceResolveInputSchema)
const decodeEffectiveState = Schema.decodeUnknownSync(
  WorkspaceEffectiveStateSchema,
)
const decodeWorkspaceError = Schema.decodeUnknownSync(
  WorkspaceServiceErrorSchema,
)

function workspaceError(
  code: WorkspaceServiceError["code"],
  message: string,
  details?: WorkspaceServiceError["details"],
): WorkspaceServiceError {
  return decodeWorkspaceError({
    code,
    message,
    details: details ?? null,
  })
}

function nowIso(): string {
  return new Date().toISOString()
}

function workspaceId(prefix: string): string {
  return `${prefix}:${crypto.randomUUID()}`
}

function stricterAccessMode(
  left: WorkspaceAccessMode,
  right: WorkspaceAccessMode,
): WorkspaceAccessMode {
  return left === "read" || right === "read" ? "read" : "readwrite"
}

function rootRoleRank(root: WorkspaceEffectiveAccessRoot): number {
  if (root.rootRole === "primary") return 0
  if (root.rootRole === "additional") return 1
  return 2
}

function accessRootFromGrant(
  grant: WorkspaceAccessGrant,
): WorkspaceEffectiveAccessRoot {
  return {
    grantId: grant.id,
    personId: grant.personId,
    spaceId: grant.spaceId,
    siteRef: grant.siteRef,
    threadId: grant.threadId,
    runId: grant.runId,
    scope: grant.scope,
    rootRole: grant.rootRole,
    sourceKind: grant.sourceKind,
    sourceId: grant.sourceId,
    producerKind: grant.producerKind,
    producerId: grant.producerId,
    hostPath: grant.hostPath,
    canonicalHostPath: grant.canonicalHostPath,
    targetPath: grant.targetPath,
    accessMode: grant.accessMode,
    readonly: grant.accessMode === "read",
    permissionPattern: grant.permissionPattern,
    restartRequired: grant.restartRequired,
  }
}

function isGrantExpired(grant: WorkspaceAccessGrant, nowMs: number): boolean {
  if (grant.status === "expired") return true
  if (grant.expiresAt === null) return false
  const expiresAtMs = Date.parse(grant.expiresAt)
  return !Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs
}

function grantAppliesToResolveInput(
  grant: WorkspaceAccessGrant,
  input: WorkspaceResolveInput,
  nowMs: number,
): boolean {
  if (grant.personId !== input.personId || grant.spaceId !== input.spaceId) {
    return false
  }
  if (grant.status !== "active" || isGrantExpired(grant, nowMs)) {
    return false
  }
  if (
    grant.siteRef !== null &&
    (input.siteRef === undefined ||
      input.siteRef === null ||
      grant.siteRef.computerId !== input.siteRef.computerId)
  ) {
    return false
  }
  const threadId = input.threadId ?? null
  const runId = input.runId ?? null
  if (grant.threadId && grant.threadId !== threadId) return false
  if (grant.runId && grant.runId !== runId) return false
  if (grant.scope === "thread" && !threadId) return false
  if (grant.scope === "run" && !runId) return false
  return true
}

function mergeDuplicateRoots(
  roots: readonly WorkspaceEffectiveAccessRoot[],
): readonly WorkspaceEffectiveAccessRoot[] {
  const rootsByCanonicalPath = new Map<string, WorkspaceEffectiveAccessRoot>()

  for (const root of roots) {
    const existing = rootsByCanonicalPath.get(root.canonicalHostPath)
    if (!existing) {
      rootsByCanonicalPath.set(root.canonicalHostPath, root)
      continue
    }

    const rootRole =
      rootRoleRank(root) < rootRoleRank(existing)
        ? root.rootRole
        : existing.rootRole
    const accessMode = stricterAccessMode(existing.accessMode, root.accessMode)
    rootsByCanonicalPath.set(root.canonicalHostPath, {
      ...existing,
      rootRole,
      accessMode,
      readonly: accessMode === "read",
      restartRequired: existing.restartRequired || root.restartRequired,
      permissionPattern:
        existing.permissionPattern ?? root.permissionPattern ?? null,
      targetPath: existing.targetPath ?? root.targetPath ?? null,
    })
  }

  return Array.from(rootsByCanonicalPath.values()).sort((left, right) => {
    const roleDelta = rootRoleRank(left) - rootRoleRank(right)
    if (roleDelta !== 0) return roleDelta
    return left.canonicalHostPath.localeCompare(right.canonicalHostPath)
  })
}

function isPathInsideRoot(input: {
  readonly pathApi: Path
  readonly requestedPath: string
  readonly rootPath: string
}): boolean {
  if (input.requestedPath === input.rootPath) return true
  const relative = input.pathApi.relative(input.rootPath, input.requestedPath)
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${input.pathApi.sep}`) &&
    !input.pathApi.isAbsolute(relative)
  )
}

export function canonicalizeHostPathWithAncestor(input: {
  readonly fileSystem: FileSystem
  readonly pathApi: Path
  readonly hostPath: string
}) {
  return Effect.gen(function* () {
    const trimmed = input.hostPath.trim()
    if (!trimmed) {
      return yield* Effect.fail(
        workspaceError("workspace_invalid_path", "Workspace path is empty."),
      )
    }
    const resolved = input.pathApi.resolve(trimmed)
    const missingSegments: Array<string> = []
    let cursor = resolved
    while (true) {
      const real = yield* input.fileSystem.realPath(cursor).pipe(Effect.result)
      if (real._tag === "Success") {
        return missingSegments.length === 0
          ? real.success
          : input.pathApi.join(real.success, ...missingSegments.reverse())
      }
      const err = real.failure
      const isNotFound =
        err._tag === "PlatformError" &&
        "reason" in err &&
        typeof err.reason === "object" &&
        err.reason !== null &&
        "_tag" in err.reason &&
        err.reason._tag === "NotFound"
      if (!isNotFound) {
        return yield* Effect.fail(
          workspaceError(
            "workspace_invalid_path",
            "Workspace path could not be canonicalized.",
            { hostPath: resolved },
          ),
        )
      }
      const parent = input.pathApi.dirname(cursor)
      if (parent === cursor) {
        return yield* Effect.fail(
          workspaceError(
            "workspace_invalid_path",
            "Workspace path has no existing ancestor.",
            { hostPath: resolved },
          ),
        )
      }
      missingSegments.push(input.pathApi.basename(cursor))
      cursor = parent
    }
  })
}

export const outerWorkspaceAuthorityServiceLayer = Layer.effect(
  WorkspaceAuthorityService,
  Effect.gen(function* () {
    const repository = yield* OuterWorkspaceRepository
    const fileSystem = yield* FileSystem
    const pathApi = yield* Path

    const canonicalizeHostPath = (hostPath: string) =>
      canonicalizeHostPathWithAncestor({ fileSystem, pathApi, hostPath })

    const normalizeTargetPath = (targetPath: string | null | undefined) => {
      const trimmed = targetPath?.trim()
      if (!trimmed) return null
      const normalized = pathApi.normalize(trimmed)
      if (!pathApi.isAbsolute(normalized)) {
        return null
      }
      return normalized
    }

    const activeGrantsFor = (input: WorkspaceResolveInput, nowMs: number) =>
      repository
        .listGrants({
          personId: input.personId,
          spaceId: input.spaceId,
          status: "active",
        })
        .pipe(
          Effect.map((grants) =>
            grants.filter((grant) =>
              grantAppliesToResolveInput(grant, input, nowMs),
            ),
          ),
          Effect.mapError(() =>
            workspaceError(
              "workspace_storage_error",
              "Unable to list workspace access grants.",
            ),
          ),
        )

    const resolveEffectiveWorkspace = (rawInput: WorkspaceResolveInput) =>
      Effect.gen(function* () {
        const input = decodeResolveInput(rawInput)
        const nowMs = Date.now()
        const resolvedAt = new Date(nowMs).toISOString()
        const grants = yield* activeGrantsFor(input, nowMs)
        const accessRoots = mergeDuplicateRoots(grants.map(accessRootFromGrant))
        const primaryAccessRoot =
          accessRoots.find((root) => root.rootRole === "primary") ?? null
        return decodeEffectiveState({
          personId: input.personId,
          spaceId: input.spaceId,
          siteRef: input.siteRef ?? null,
          threadId: input.threadId ?? null,
          runId: input.runId ?? null,
          executionCwd: primaryAccessRoot?.canonicalHostPath ?? null,
          primaryAccessRoot,
          accessRoots,
          resolvedAt,
        })
      })

    return WorkspaceAuthorityService.of({
      grantAccessRoot: (rawInput) =>
        Effect.gen(function* () {
          const input = decodeGrantCreateInput(rawInput)
          const now = nowIso()
          const canonicalHostPath = yield* canonicalizeHostPath(input.hostPath)
          const targetPath = normalizeTargetPath(input.targetPath)
          if (input.targetPath && !targetPath) {
            return yield* Effect.fail(
              workspaceError(
                "workspace_invalid_path",
                "Workspace mount target path must be absolute.",
                { targetPath: input.targetPath },
              ),
            )
          }
          const grantId = input.id ?? workspaceId("workspace_grant")
          if (input.id !== undefined) {
            const existing = yield* repository
              .getGrant(input.id)
              .pipe(
                Effect.mapError(() =>
                  workspaceError(
                    "workspace_storage_error",
                    "Unable to check existing workspace access grant.",
                  ),
                ),
              )
            if (
              existing !== null &&
              (existing.personId !== input.personId ||
                existing.spaceId !== input.spaceId ||
                existing.status === "revoked")
            ) {
              return yield* Effect.fail(
                workspaceError(
                  "workspace_access_denied",
                  "Cannot overwrite a revoked or differently owned workspace grant.",
                  { grantId: input.id },
                ),
              )
            }
          }
          const grant: WorkspaceAccessGrant = {
            id: grantId,
            personId: input.personId,
            spaceId: input.spaceId,
            siteRef: input.siteRef ?? null,
            threadId: input.threadId ?? null,
            runId: input.runId ?? null,
            scope: input.scope,
            rootRole: input.rootRole,
            sourceKind: input.sourceKind,
            sourceId: input.sourceId ?? null,
            producerKind: input.producerKind ?? null,
            producerId: input.producerId ?? null,
            hostPath: input.hostPath,
            canonicalHostPath,
            targetPath,
            accessMode: input.accessMode,
            permissionPattern: input.permissionPattern ?? null,
            restartRequired: input.restartRequired ?? false,
            status: "active",
            createdAt: now,
            updatedAt: now,
            expiresAt: input.expiresAt ?? null,
            revokedAt: null,
            metadata: input.metadata ?? null,
          }
          return yield* repository
            .upsertGrant(grant)
            .pipe(
              Effect.mapError(() =>
                workspaceError(
                  "workspace_storage_error",
                  "Unable to persist workspace access grant.",
                ),
              ),
            )
        }),
      revokeGrant: (rawInput) =>
        Effect.gen(function* () {
          const input = decodeGrantRevokeInput(rawInput)
          return yield* repository
            .revokeGrant({
              grantId: input.grantId,
              revokedAt: input.revokedAt ?? nowIso(),
            })
            .pipe(
              Effect.mapError(() =>
                workspaceError(
                  "workspace_storage_error",
                  "Unable to revoke workspace access grant.",
                ),
              ),
            )
        }),
      listGrants: (rawInput: WorkspaceGrantListInput) =>
        Effect.gen(function* () {
          const input = decodeGrantListInput(rawInput)
          return yield* repository
            .listGrants(input)
            .pipe(
              Effect.mapError(() =>
                workspaceError(
                  "workspace_storage_error",
                  "Unable to list workspace access grants.",
                ),
              ),
            )
        }),
      resolveEffectiveWorkspace,
      assertAccess: (input) =>
        Effect.gen(function* () {
          const state = yield* resolveEffectiveWorkspace({
            personId: input.personId,
            spaceId: input.spaceId,
            siteRef: input.siteRef ?? null,
            threadId: input.threadId ?? null,
            runId: input.runId ?? null,
          })
          const requestedPath = yield* canonicalizeHostPath(input.requestedPath)
          const requiredAccessMode = input.requiredAccessMode ?? "read"
          const matchingRoots = state.accessRoots.filter((candidate) =>
            isPathInsideRoot({
              pathApi,
              requestedPath,
              rootPath: candidate.canonicalHostPath,
            }),
          )
          if (matchingRoots.length === 0) {
            return yield* Effect.fail(
              workspaceError(
                "workspace_access_denied",
                "Requested path is outside the effective workspace roots.",
                { requestedPath },
              ),
            )
          }
          const blockingReadOnly = matchingRoots.find(
            (candidate) => candidate.accessMode !== "readwrite",
          )
          if (
            requiredAccessMode === "readwrite" &&
            blockingReadOnly !== undefined
          ) {
            return yield* Effect.fail(
              workspaceError(
                "workspace_access_denied",
                "Requested path is not writable in the effective workspace.",
                { requestedPath, rootPath: blockingReadOnly.canonicalHostPath },
              ),
            )
          }
          return state
        }),
    })
  }),
)

export { workspaceError as workspaceServiceError }
