import path from "node:path"
import { Predicate } from "effect"

import type {
  ProcessorPlainValue,
  ProcessorToolAccessHint,
  ProcessorToolPermissionRequest,
  ProcessorToolPreflightContext,
  ProcessorToolPreflightResult,
  ProcessorUnknownRecord,
} from "./types.js"

const INTERNAL_IPC_ROOT = "/workspace/ipc"
const INTERNAL_PROCESSOR_ROOT = "/workspace/processor"
const INTERNAL_PROCESSOR_SKILLS_ROOT = "/workspace/processor/skills"
const INTERNAL_IPC_PATH_MESSAGE =
  "Paths under /workspace/ipc are internal runner IPC state. Do not access them directly; use the enabled processor, messaging, and admin tools instead."
const INTERNAL_PROCESSOR_STATE_PATH_MESSAGE =
  "Paths under /workspace/processor are internal runner state and are not directly accessible, except for read-only skill files under /workspace/processor/skills."

export interface ResolvedExternalPathTarget {
  requestedPath: string
  hostTargetPath: string
  sandboxTargetPath: string
}

interface ToolFilesystemAccessTarget extends ResolvedExternalPathTarget {
  kind: "file" | "directory"
  mode: "read" | "write"
}

type MountedPathEntry = {
  hostPath: string
  targetPath: string
  readonly: boolean
  source: string
}

interface ProcessorMountedExternalAccess {
  readonly mounted: boolean
  readonly readonly: boolean
}

export function continueToolPreflight<Args>(
  args: Args,
  permissionRequests: ProcessorToolPermissionRequest[] = [],
): ProcessorToolPreflightResult<Args> {
  return {
    action: "continue",
    args,
    permissionRequests,
  }
}

function optionalString(value: ProcessorPlainValue): string | undefined {
  if (!Predicate.isString(value)) return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export function normalizeAbsolutePath(candidate: string): string {
  return path.resolve(candidate).replace(/\\/g, "/")
}

function normalizeConfiguredPath(
  value: string | undefined,
): string | undefined {
  const trimmed = optionalString(value)
  return trimmed ? normalizeAbsolutePath(trimmed) : undefined
}

export function isWithinRoot(targetPath: string, rootPath: string): boolean {
  const relative = path.relative(rootPath, targetPath)
  return !relative.startsWith("..") && !path.isAbsolute(relative)
}

function resolveMountedPaths(
  context: ProcessorToolPreflightContext,
): MountedPathEntry[] {
  const mountedPaths = new Map<string, MountedPathEntry>()

  for (const mountedPath of context.mountedPaths || []) {
    const hostPath = normalizeConfiguredPath(mountedPath.hostPath)
    const targetPath = normalizeConfiguredPath(mountedPath.targetPath)
    if (!hostPath || !targetPath) continue
    const key = `${hostPath}\u0000${targetPath}`
    if (!mountedPaths.has(key)) {
      mountedPaths.set(key, {
        hostPath,
        targetPath,
        readonly: mountedPath.readonly,
        source: optionalString(mountedPath.source) || "mounted_path",
      })
    }
  }

  return [...mountedPaths.values()].sort(
    (left, right) =>
      Math.max(right.hostPath.length, right.targetPath.length) -
      Math.max(left.hostPath.length, left.targetPath.length),
  )
}

function resolveMountedPathMatch(input: {
  candidatePath: string
  context: ProcessorToolPreflightContext
}):
  | {
      mountedPath: MountedPathEntry
      relativePath: string
    }
  | undefined {
  const normalizedCandidatePath = normalizeAbsolutePath(input.candidatePath)
  let bestMatch:
    | {
        mountedPath: MountedPathEntry
        relativePath: string
        matchedPrefixLength: number
      }
    | undefined

  for (const mountedPath of resolveMountedPaths(input.context)) {
    if (isWithinRoot(normalizedCandidatePath, mountedPath.hostPath)) {
      const matchedPrefixLength = mountedPath.hostPath.length
      if (
        bestMatch === undefined ||
        matchedPrefixLength > bestMatch.matchedPrefixLength ||
        (matchedPrefixLength === bestMatch.matchedPrefixLength &&
          mountedPath.readonly &&
          !bestMatch.mountedPath.readonly)
      ) {
        bestMatch = {
          mountedPath,
          relativePath: path.relative(
            mountedPath.hostPath,
            normalizedCandidatePath,
          ),
          matchedPrefixLength,
        }
      }
    }
    if (isWithinRoot(normalizedCandidatePath, mountedPath.targetPath)) {
      const matchedPrefixLength = mountedPath.targetPath.length
      if (
        bestMatch === undefined ||
        matchedPrefixLength > bestMatch.matchedPrefixLength ||
        (matchedPrefixLength === bestMatch.matchedPrefixLength &&
          mountedPath.readonly &&
          !bestMatch.mountedPath.readonly)
      ) {
        bestMatch = {
          mountedPath,
          relativePath: path.relative(
            mountedPath.targetPath,
            normalizedCandidatePath,
          ),
          matchedPrefixLength,
        }
      }
    }
  }

  return bestMatch
    ? {
        mountedPath: bestMatch.mountedPath,
        relativePath: bestMatch.relativePath,
      }
    : undefined
}

export function resolveExternalPathTarget(
  candidate: string,
  context: ProcessorToolPreflightContext,
): ResolvedExternalPathTarget | undefined {
  const requestedPath = candidate.trim()
  if (!requestedPath) return undefined

  const hostHomeDirectory = normalizeConfiguredPath(context.hostHomeDirectory)
  const sandboxHomeDirectory = normalizeConfiguredPath(
    context.sandboxHomeDirectory || context.hostHomeDirectory,
  )

  const resolveHomeRelativeTarget = (
    relativeSuffix: string,
  ): ResolvedExternalPathTarget | undefined => {
    if (!hostHomeDirectory) return undefined
    const sandboxBaseDirectory = sandboxHomeDirectory || hostHomeDirectory

    return {
      requestedPath,
      hostTargetPath: normalizeAbsolutePath(
        path.join(hostHomeDirectory, relativeSuffix),
      ),
      sandboxTargetPath: normalizeAbsolutePath(
        path.join(sandboxBaseDirectory, relativeSuffix),
      ),
    }
  }

  if (
    requestedPath === "~" ||
    requestedPath === "$HOME" ||
    requestedPath === "${HOME}"
  ) {
    return resolveHomeRelativeTarget("")
  }

  if (requestedPath.startsWith("~/")) {
    return resolveHomeRelativeTarget(requestedPath.slice(2))
  }

  if (requestedPath.startsWith("$HOME/")) {
    return resolveHomeRelativeTarget(requestedPath.slice("$HOME/".length))
  }

  if (requestedPath.startsWith("${HOME}/")) {
    return resolveHomeRelativeTarget(requestedPath.slice("${HOME}/".length))
  }

  let resolvedCandidate = requestedPath
  if (!path.isAbsolute(requestedPath)) {
    const normalizedRelative = path.posix.normalize(
      requestedPath.replace(/\\/g, "/"),
    )
    if (normalizedRelative !== ".." && !normalizedRelative.startsWith("../")) {
      return undefined
    }
    resolvedCandidate = path.posix.resolve(
      "/workspace/group",
      normalizedRelative,
    )
  }

  const normalizedAbsolutePath = normalizeAbsolutePath(resolvedCandidate)
  const mountedPathMatch = resolveMountedPathMatch({
    candidatePath: normalizedAbsolutePath,
    context,
  })
  if (mountedPathMatch) {
    const { mountedPath, relativePath } = mountedPathMatch
    return {
      requestedPath,
      hostTargetPath: normalizeAbsolutePath(
        path.join(mountedPath.hostPath, relativePath),
      ),
      sandboxTargetPath: normalizeAbsolutePath(
        path.join(mountedPath.targetPath, relativePath),
      ),
    }
  }

  if (
    hostHomeDirectory &&
    sandboxHomeDirectory &&
    isWithinRoot(normalizedAbsolutePath, sandboxHomeDirectory)
  ) {
    const relativePath = path.relative(
      sandboxHomeDirectory,
      normalizedAbsolutePath,
    )
    return {
      requestedPath,
      hostTargetPath: normalizeAbsolutePath(
        path.join(hostHomeDirectory, relativePath),
      ),
      sandboxTargetPath: normalizedAbsolutePath,
    }
  }

  return {
    requestedPath,
    hostTargetPath: normalizedAbsolutePath,
    sandboxTargetPath: normalizedAbsolutePath,
  }
}

export function resolveInternalPathDenialMessage(
  targetPath: string,
  mode?: "read" | "write" | "readonly" | "readwrite",
): string | undefined {
  if (isWithinRoot(targetPath, INTERNAL_IPC_ROOT)) {
    return INTERNAL_IPC_PATH_MESSAGE
  }

  if (isWithinRoot(targetPath, INTERNAL_PROCESSOR_ROOT)) {
    const isReadOnly = mode === "read" || mode === "readonly"
    if (
      !isWithinRoot(targetPath, INTERNAL_PROCESSOR_SKILLS_ROOT) ||
      (mode !== undefined && !isReadOnly)
    ) {
      return INTERNAL_PROCESSOR_STATE_PATH_MESSAGE
    }
  }

  return undefined
}

export function resolveMountedExternalAccess(input: {
  hostTargetPath: string
  sandboxTargetPath: string
  context: ProcessorToolPreflightContext
}): ProcessorMountedExternalAccess {
  for (const trustedRoot of ["/app"]) {
    if (isWithinRoot(input.sandboxTargetPath, trustedRoot)) {
      return { mounted: true, readonly: false }
    }
  }

  const mountedPathMatch =
    resolveMountedPathMatch({
      candidatePath: input.hostTargetPath,
      context: input.context,
    }) ||
    resolveMountedPathMatch({
      candidatePath: input.sandboxTargetPath,
      context: input.context,
    })
  if (mountedPathMatch) {
    return {
      mounted: true,
      readonly: mountedPathMatch.mountedPath.readonly,
    }
  }

  return {
    mounted: false,
    readonly: true,
  }
}

function guessPathKind(
  candidate: string,
  fallback: "file" | "directory",
): "file" | "directory" {
  if (candidate.endsWith("/") || candidate.endsWith(path.sep)) {
    return "directory"
  }
  const basename = path.basename(candidate)
  if (basename.includes(".")) {
    return "file"
  }
  return fallback
}

function isHomeAliasedPath(candidate: string): boolean {
  return (
    candidate === "~" ||
    candidate === "$HOME" ||
    candidate === "${HOME}" ||
    candidate.startsWith("~/") ||
    candidate.startsWith("$HOME/") ||
    candidate.startsWith("${HOME}/")
  )
}

export function shouldRewriteResolvedPath(
  rawCandidate: string,
  resolved: ResolvedExternalPathTarget,
): boolean {
  const trimmedCandidate = rawCandidate.trim()
  if (!trimmedCandidate) return false

  if (isHomeAliasedPath(trimmedCandidate)) {
    return resolved.sandboxTargetPath !== trimmedCandidate
  }

  if (!path.isAbsolute(trimmedCandidate)) {
    return false
  }

  return normalizeAbsolutePath(trimmedCandidate) !== resolved.sandboxTargetPath
}

function normalizePathCandidateForExecution(
  rawCandidate: string,
  context: ProcessorToolPreflightContext,
): string {
  const resolved = resolveExternalPathTarget(rawCandidate, context)
  if (!resolved || !shouldRewriteResolvedPath(rawCandidate, resolved)) {
    return rawCandidate
  }

  return resolved.sandboxTargetPath
}

function normalizeArgsForAccessHints(input: {
  args: ProcessorUnknownRecord
  context: ProcessorToolPreflightContext
  accessHints: ProcessorToolAccessHint[] | undefined
}): ProcessorUnknownRecord {
  const hints = input.accessHints || []
  if (hints.length === 0) {
    return input.args
  }

  const normalizedArgs = { ...input.args }
  let changed = false

  for (const hint of hints) {
    if (hint.kind !== "fs") continue
    const rawValue = normalizedArgs[hint.arg]
    if (Predicate.isString(rawValue)) {
      const normalizedValue = normalizePathCandidateForExecution(
        rawValue,
        input.context,
      )
      if (normalizedValue !== rawValue) {
        normalizedArgs[hint.arg] = normalizedValue
        changed = true
      }
      continue
    }

    if (Array.isArray(rawValue)) {
      const normalizedValues = rawValue.map((entry) =>
        Predicate.isString(entry)
          ? normalizePathCandidateForExecution(entry, input.context)
          : entry,
      )
      if (normalizedValues.some((entry, index) => entry !== rawValue[index])) {
        normalizedArgs[hint.arg] = normalizedValues
        changed = true
      }
    }
  }

  return changed ? normalizedArgs : input.args
}

function resolveFilesystemAccessTargets(input: {
  args: ProcessorUnknownRecord
  accessHints: ProcessorToolAccessHint[] | undefined
  context: ProcessorToolPreflightContext
}): ToolFilesystemAccessTarget[] {
  const targets: ToolFilesystemAccessTarget[] = []

  for (const hint of input.accessHints || []) {
    if (hint.kind !== "fs") continue
    const rawValue = input.args[hint.arg]
    const rawCandidates = Array.isArray(rawValue)
      ? rawValue.filter(Predicate.isString)
      : Predicate.isString(rawValue)
        ? [rawValue]
        : []

    for (const rawCandidate of rawCandidates) {
      const resolved = resolveExternalPathTarget(rawCandidate, input.context)
      if (!resolved) continue
      targets.push({
        ...resolved,
        kind: hint.pathKind || guessPathKind(rawCandidate, "file"),
        mode: hint.mode,
      })
    }
  }

  return targets
}

export function createExternalDirectoryPermissionRequest(input: {
  toolName: string
  context: ProcessorToolPreflightContext
  candidate: ResolvedExternalPathTarget & { kind: "file" | "directory" }
  accessMode: "readonly" | "readwrite"
}): ProcessorToolPermissionRequest {
  const hostSourcePath =
    input.candidate.kind === "directory"
      ? input.candidate.hostTargetPath
      : path.dirname(input.candidate.hostTargetPath)
  const sandboxRetryPath =
    input.candidate.kind === "directory"
      ? input.candidate.sandboxTargetPath
      : path.dirname(input.candidate.sandboxTargetPath)
  const parentDir =
    input.candidate.kind === "directory"
      ? input.candidate.hostTargetPath
      : path.dirname(input.candidate.hostTargetPath)
  const pattern = path.join(parentDir, "*").replace(/\\/g, "/")

  return {
    permission: "external_directory",
    patterns: [pattern],
    metadata: {
      requestedPath: input.candidate.requestedPath,
      hostSourcePath,
      sandboxRetryPath,
      parentDir,
      mountRoot: hostSourcePath,
      kind: input.candidate.kind,
      accessMode: input.accessMode,
      runId: input.context.runId,
      threadId: input.context.threadId,
      processorSessionId: input.context.processorSessionId,
      chatJid: input.context.chatJid,
      spaceSlug: input.context.spaceSlug,
      toolName: input.toolName,
    },
  }
}

export function synthesizePreflightFromAccessHints(input: {
  toolName: string
  args: ProcessorUnknownRecord
  accessHints: ProcessorToolAccessHint[] | undefined
  context: ProcessorToolPreflightContext
}): ProcessorToolPreflightResult {
  const normalizedArgs = normalizeArgsForAccessHints({
    args: input.args,
    context: input.context,
    accessHints: input.accessHints,
  })
  const hintedTargets = resolveFilesystemAccessTargets({
    args: input.args,
    accessHints: input.accessHints,
    context: input.context,
  })
  if (hintedTargets.length === 0) {
    return continueToolPreflight(normalizedArgs)
  }

  for (const target of hintedTargets) {
    const internalPathDenialMessage = resolveInternalPathDenialMessage(
      target.sandboxTargetPath,
      target.mode,
    )
    if (internalPathDenialMessage) {
      return {
        action: "deny",
        message: internalPathDenialMessage,
      }
    }
  }

  const permissionRequests: ProcessorToolPermissionRequest[] = []
  const seenKeys = new Set<string>()
  for (const target of hintedTargets) {
    const targetAccessMode: "readonly" | "readwrite" =
      target.mode === "write" ? "readwrite" : "readonly"
    const mounted = resolveMountedExternalAccess({
      hostTargetPath: target.hostTargetPath,
      sandboxTargetPath: target.sandboxTargetPath,
      context: input.context,
    })
    if (
      mounted.mounted &&
      (targetAccessMode === "readonly" || !mounted.readonly)
    ) {
      continue
    }
    const request = createExternalDirectoryPermissionRequest({
      toolName: input.toolName,
      context: input.context,
      candidate: target,
      accessMode: targetAccessMode,
    })
    const key = `${request.patterns.join("\u0000")}\u0000${targetAccessMode}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    permissionRequests.push(request)
  }

  return continueToolPreflight(normalizedArgs, permissionRequests)
}
