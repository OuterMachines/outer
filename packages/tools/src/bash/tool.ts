import type {
  ProcessorToolInvocationContext,
  ProcessorToolPermissionRequest,
  ProcessorToolPreflightContext,
  ProcessorToolPreflightResult,
} from "@outer/processor"
import {
  continueToolPreflight,
  createExternalDirectoryPermissionRequest,
  isWithinRoot,
  normalizeAbsolutePath,
  type ResolvedExternalPathTarget,
  resolveExternalPathTarget,
  resolveInternalPathDenialMessage,
  resolveMountedExternalAccess,
  shouldRewriteResolvedPath,
} from "@outer/processor"
import { Option, Schema } from "effect"

import { scanBashCommand } from "./scanner.js"

interface ShellPathMatch {
  candidate: string
  resolved: ResolvedExternalPathTarget
  kind: "file" | "directory"
  start: number
  end: number
}

interface ShellCommandAnalysis {
  accessMode: "readonly" | "readwrite"
  matches: ShellPathMatch[]
  dedupedMatches: ShellPathMatch[]
  normalizedCommand: string
  bashPermissionPatterns: string[]
  onlyCd: boolean
  parseSucceeded: boolean
}

const BashToolPreflightArgsSchema = Schema.Record(Schema.String, Schema.Unknown)
export type BashToolPreflightArgs = Schema.Schema.Type<
  typeof BashToolPreflightArgsSchema
>

type MountedPathExecutionContext = Pick<
  ProcessorToolInvocationContext,
  | "chatJid"
  | "place"
  | "hostHomeDirectory"
  | "mountedPaths"
  | "processorSessionId"
  | "runId"
  | "sandboxHomeDirectory"
  | "spaceSlug"
  | "threadId"
  | "workspacePrimaryDir"
>

type MountedPathExistenceEnvironment = {
  exists(input: { path: string }): Promise<boolean>
}

function executionPreflightContext(
  context: MountedPathExecutionContext,
): ProcessorToolPreflightContext {
  return {
    runId: context.runId,
    threadId: context.threadId,
    processorSessionId: context.processorSessionId,
    spaceSlug: context.spaceSlug ?? "",
    chatJid: context.chatJid ?? "",
    mountedPaths: context.mountedPaths,
    hostHomeDirectory: context.hostHomeDirectory,
    sandboxHomeDirectory: context.sandboxHomeDirectory,
  }
}

async function pathExists(
  environment: MountedPathExistenceEnvironment,
  path: string,
): Promise<boolean> {
  try {
    return await environment.exists({ path })
  } catch {
    return false
  }
}

async function usesHostMountedPathProjection(
  context: MountedPathExecutionContext,
  environment?: MountedPathExistenceEnvironment,
): Promise<boolean> {
  const existenceEnvironment = environment ?? context.place
  const primaryDirectory = context.workspacePrimaryDir?.trim()
  if (!primaryDirectory) return false

  const normalizedPrimaryDirectory = normalizeAbsolutePath(primaryDirectory)
  let hostMatchLength = 0
  let targetMatchLength = 0
  const targetMounts = []

  for (const mount of context.mountedPaths ?? []) {
    const hostPath = normalizeAbsolutePath(mount.hostPath)
    const targetPath = normalizeAbsolutePath(mount.targetPath)
    if (hostPath === targetPath) continue
    if (isWithinRoot(normalizedPrimaryDirectory, hostPath)) {
      hostMatchLength = Math.max(hostMatchLength, hostPath.length)
    }
    if (isWithinRoot(normalizedPrimaryDirectory, targetPath)) {
      targetMatchLength = Math.max(targetMatchLength, targetPath.length)
      targetMounts.push({ hostPath, targetPath })
    }
  }

  if (hostMatchLength > targetMatchLength) return true
  if (targetMatchLength === 0 || !existenceEnvironment) return false
  if (await pathExists(existenceEnvironment, normalizedPrimaryDirectory)) {
    return false
  }

  for (const mount of targetMounts) {
    const suffix = normalizedPrimaryDirectory.slice(mount.targetPath.length)
    if (await pathExists(existenceEnvironment, `${mount.hostPath}${suffix}`)) {
      return true
    }
  }
  return false
}

function hostMountedPathReplacement(
  candidate: string,
  resolved: ResolvedExternalPathTarget,
): string {
  if (
    resolved.hostTargetPath === resolved.sandboxTargetPath ||
    !candidate.startsWith("/") ||
    normalizeAbsolutePath(candidate) !== resolved.sandboxTargetPath
  ) {
    return candidate
  }
  return resolved.hostTargetPath
}

export async function projectMountedPathForExecution(
  candidate: string,
  context: MountedPathExecutionContext,
  environment?: MountedPathExistenceEnvironment,
): Promise<string> {
  if (!(await usesHostMountedPathProjection(context, environment))) {
    return candidate
  }
  const resolved = resolveExternalPathTarget(
    candidate,
    executionPreflightContext(context),
  )
  return resolved ? hostMountedPathReplacement(candidate, resolved) : candidate
}

export async function projectBashCommandForExecution(
  command: string,
  context: MountedPathExecutionContext,
  environment?: MountedPathExistenceEnvironment,
): Promise<string> {
  if (!(await usesHostMountedPathProjection(context, environment)))
    return command
  const analysis = await analyzeShellCommand(
    command,
    executionPreflightContext(context),
  )
  return normalizeShellCommandWithMatches(command, analysis.matches, "host")
}

export async function preflightCoreBashTool(
  args: BashToolPreflightArgs,
  context: ProcessorToolPreflightContext,
): Promise<ProcessorToolPreflightResult> {
  const decodedCommand = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(args.command),
  )
  const command = decodedCommand?.trim()
  if (!command) {
    return continueToolPreflight(args)
  }

  const analysis = await analyzeShellCommand(command, context)
  const normalizedArgs =
    analysis.normalizedCommand === command
      ? args
      : {
          ...args,
          command: analysis.normalizedCommand,
        }

  const permissionRequests: ProcessorToolPermissionRequest[] = []

  const externalRequest = resolveShellPathAccess(analysis, context)
  if (externalRequest?.kind === "deny") {
    return {
      action: "deny",
      message: externalRequest.message,
    }
  }
  if (externalRequest?.kind === "requests") {
    permissionRequests.push(...externalRequest.requests)
  }

  const bashPermissionRequest = resolveBashPermissionRequest(command, analysis)
  if (bashPermissionRequest) {
    permissionRequests.push(bashPermissionRequest)
  }

  return continueToolPreflight(normalizedArgs, permissionRequests)
}

async function analyzeShellCommand(
  command: string,
  context: ProcessorToolPreflightContext,
): Promise<ShellCommandAnalysis> {
  const scanned = await scanBashCommand(command)
  const parsedMatches = scanned.ok
    ? scanned.matches.flatMap((match) => {
        const resolved = resolveExternalPathTarget(match.candidate, context)
        if (!resolved) {
          return []
        }

        return [
          {
            candidate: match.candidate,
            resolved,
            kind: match.pathKind,
            start: match.start,
            end: match.end,
          } satisfies ShellPathMatch,
        ]
      })
    : []
  const matches =
    parsedMatches.length > 0 || scanned.ok
      ? parsedMatches
      : findLegacyShellPathMatches(command, context)
  const accessMode =
    matches.length > 0 && isMutatingShellCommand(command)
      ? "readwrite"
      : "readonly"
  const dedupedMatches = dedupeShellMatches(matches)
  const bashPermissionPatterns = scanned.ok
    ? dedupeStrings(
        scanned.patterns
          .filter((pattern) => pattern.commandName !== "cd")
          .map((pattern) => pattern.source),
      )
    : command.trim()
      ? [command.trim()]
      : []
  const onlyCd =
    scanned.ok &&
    scanned.patterns.length > 0 &&
    scanned.patterns.every((pattern) => pattern.commandName === "cd") &&
    matches.length === 0

  return {
    accessMode,
    matches,
    dedupedMatches,
    normalizedCommand: normalizeShellCommandWithMatches(command, matches),
    bashPermissionPatterns,
    onlyCd,
    parseSucceeded: scanned.ok,
  }
}

function findLegacyShellPathMatches(
  command: string,
  context: ProcessorToolPreflightContext,
): ShellPathMatch[] {
  const matches: ShellPathMatch[] = []
  const pattern =
    /(?:^|[\s"'`])((?:~|\$HOME|\$\{HOME\})(?:\/[^\s"'`]+)?|\/[^\s"'`]+)/g

  for (const match of command.matchAll(pattern)) {
    const candidate = match[1]?.trim()
    const fullMatch = match[0]
    const matchIndex = typeof match.index === "number" ? match.index : -1
    if (!candidate || !fullMatch || matchIndex < 0) continue

    const resolved = resolveExternalPathTarget(candidate, context)
    if (!resolved) continue

    const start = matchIndex + fullMatch.lastIndexOf(candidate)
    matches.push({
      candidate,
      resolved,
      start,
      end: start + candidate.length,
      kind: guessShellPathKind(command, candidate),
    })
  }

  return matches
}

function dedupeShellMatches(matches: ShellPathMatch[]): ShellPathMatch[] {
  const targets: ShellPathMatch[] = []
  const seen = new Set<string>()

  for (const match of matches) {
    const resolved = match.resolved
    const key = [
      resolved.requestedPath,
      resolved.hostTargetPath,
      resolved.sandboxTargetPath,
    ].join("\u0000")
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    targets.push(match)
  }

  return targets
}

function resolveShellPathAccess(
  analysis: ShellCommandAnalysis,
  context: ProcessorToolPreflightContext,
):
  | {
      kind: "deny"
      message: string
    }
  | {
      kind: "requests"
      requests: Array<
        ReturnType<typeof createExternalDirectoryPermissionRequest>
      >
    }
  | undefined {
  if (analysis.dedupedMatches.length === 0) {
    return undefined
  }

  for (const match of analysis.dedupedMatches) {
    const internalPathDenialMessage = resolveInternalPathDenialMessage(
      match.resolved.sandboxTargetPath,
      analysis.accessMode,
    )
    if (internalPathDenialMessage) {
      return {
        kind: "deny",
        message: internalPathDenialMessage,
      }
    }
  }

  const requests: Array<
    ReturnType<typeof createExternalDirectoryPermissionRequest>
  > = []
  const seenKeys = new Set<string>()

  for (const match of analysis.dedupedMatches) {
    const candidate = {
      ...match.resolved,
      kind: match.kind,
    }
    const mounted = resolveMountedExternalAccess({
      hostTargetPath: candidate.hostTargetPath,
      sandboxTargetPath: candidate.sandboxTargetPath,
      context,
    })
    if (
      mounted.mounted &&
      (analysis.accessMode === "readonly" || !mounted.readonly)
    ) {
      continue
    }
    const request = createExternalDirectoryPermissionRequest({
      toolName: "bash",
      context,
      candidate,
      accessMode: analysis.accessMode,
    })
    const dedupeKey = request.patterns.join("\u0000")
    if (seenKeys.has(dedupeKey)) continue
    seenKeys.add(dedupeKey)
    requests.push(request)
  }

  return requests.length > 0 ? { kind: "requests", requests } : undefined
}

function resolveBashPermissionRequest(
  command: string,
  analysis: ShellCommandAnalysis,
): ProcessorToolPermissionRequest | undefined {
  const trimmed = command.trim()
  if (!trimmed || analysis.onlyCd) {
    return undefined
  }
  const patterns =
    analysis.parseSucceeded && analysis.bashPermissionPatterns.length > 0
      ? analysis.bashPermissionPatterns
      : [trimmed]
  if (patterns.length === 0) {
    return undefined
  }

  return {
    permission: "bash",
    patterns,
  }
}

function shellQuoteReplacement(
  value: string,
  command: string,
  start: number,
): string {
  if (/^[\w./:@%+=,-]+$/u.test(value)) return value
  const prevChar = start > 0 ? command[start - 1] : undefined
  if (prevChar === '"') {
    return value.replace(/(["\\$`])/gu, "\\$1")
  }
  if (prevChar === "'") {
    return value.replace(/'/gu, "'\\''")
  }
  return `'${value.replace(/'/gu, "'\\''")}'`
}

function normalizeShellCommandWithMatches(
  command: string,
  matches: ShellPathMatch[],
  projection: "sandbox" | "host" = "sandbox",
): string {
  if (matches.length === 0) {
    return command
  }

  const orderedMatches = [...matches].sort(
    (left, right) => left.start - right.start || right.end - left.end,
  )
  let normalizedCommand = ""
  let lastIndex = 0
  let changed = false

  for (const match of orderedMatches) {
    if (match.start < lastIndex) {
      continue
    }
    normalizedCommand += command.slice(lastIndex, match.start)
    const hasExpansion =
      match.candidate.includes("$(") ||
      match.candidate.includes("`") ||
      /\$(?!HOME\b|\{HOME\})/u.test(match.candidate)
    const rawReplacement = hasExpansion
      ? match.candidate
      : projection === "host"
        ? hostMountedPathReplacement(match.candidate, match.resolved)
        : shouldRewriteResolvedPath(match.candidate, match.resolved)
          ? match.resolved.sandboxTargetPath
          : match.candidate
    const replacement =
      rawReplacement === match.candidate
        ? match.candidate
        : shellQuoteReplacement(rawReplacement, command, match.start)
    normalizedCommand += replacement
    if (replacement !== match.candidate) {
      changed = true
    }
    lastIndex = match.end
  }

  normalizedCommand += command.slice(lastIndex)
  return changed ? normalizedCommand : command
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>()
  const deduped: string[] = []

  for (const value of values) {
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    deduped.push(trimmed)
  }

  return deduped
}

function guessShellPathKind(
  command: string,
  candidate: string,
): "file" | "directory" {
  const directoryCommand = /\b(ls|cd|find|du|tree|pwd|stat)\b/.test(command)

  if (candidate.endsWith("/")) {
    return "directory"
  }
  return directoryCommand ? "directory" : "file"
}

function isMutatingShellCommand(command: string): boolean {
  const mutatingVerbs =
    /\b(rm|mv|cp|ln|dd|unlink|shred|patch|touch|mkdir|rmdir|chmod|chown|truncate|install|tee|sed\s+-i|perl\s+-i|git\s+(apply|am|checkout|switch|restore|clean|reset|rm|mv)|npm\s+(install|uninstall)|pnpm\s+(install|add|remove)|bun\s+(install|add|remove|update)|yarn\s+(install|add|remove))\b/
  const redirection = /(^|[^<])>>?|<>/
  return mutatingVerbs.test(command) || redirection.test(command)
}
