import type { SpacePermissionSettings } from "@outer/gate/contracts/space-place-permission"
import {
  SHELL_PID_PLACEHOLDER,
  SHELL_SCRATCH_PLACEHOLDER,
  type ShellCommandInvocation,
  type ShellRmInvocation,
  type ShellWordOrigin,
  inspectShellRmCommands,
  parseShellCommandParts,
  type ShellCommandInput,
  type ShellCommandWords,
} from "@outer/tools/bash-scanner"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Option } from "effect"
import { lstat, realpath, stat } from "node:fs/promises"
import path from "node:path"
import {
  type CommandWords,
  codeNames,
  innerCommands,
  programName,
  runsCodeFrom,
  samePath,
  writtenBy,
} from "#outer/execution-host/command-wrappers"

type CommandPermissionDecision = "allow" | "ask" | "forbidden"

type CommandRule = SpacePermissionSettings["commandRules"][number]

const wrapperDepthLimit = 8

function parsed<A>(
  parse: (script: string) => Promise<A | null>,
  script: string,
) {
  return Effect.tryPromise(() => parse(script)).pipe(
    Effect.tapError((cause) =>
      Effect.logError(
        "The shell parser could not read a command, so the command needs a decision.",
        cause,
      ),
    ),
    Effect.option,
  )
}

type CommandPart = {
  readonly text: string
  readonly words: CommandWords
  readonly wordOrigins: ReadonlyArray<ShellWordOrigin | null>
  readonly firstTrusted: boolean
  readonly unreadable: boolean
  readonly safeScratchRm?: boolean
  readonly code: ReadonlyArray<string>
  readonly reuseWords?: ReadonlyArray<string | null> | undefined
  readonly reuseKey: string | null
}

export type TemporaryScratchScope = {
  readonly cwd: string | undefined
  readonly home?: string | undefined
  readonly scratchDirs: ReadonlyArray<string>
  readonly protectedPaths: ReadonlyArray<string>
  readonly envValues: Readonly<Record<string, string>>
}

type VerifiedScratchScope = {
  readonly cwd: string | null
  readonly home: string | undefined
  readonly realScratchRoots: ReadonlyArray<string>
  readonly realProtectedPaths: ReadonlyArray<string>
  readonly realProtectedScratchSubtrees: ReadonlyArray<string>
  readonly envValues: Readonly<Record<string, string>>
}

const ALLOWED_RM_LONG_FLAGS = new Set([
  "--force",
  "--recursive",
  "--dir",
  "--verbose",
  "--interactive",
  "--one-file-system",
  "--preserve-root",
])

const ALLOWED_RM_SHORT_FLAGS = /^[rRfiIdvP]+$/u

async function canonicalPathOnDisk(target: string): Promise<string | null> {
  const resolved = path.resolve(target)
  const pending: Array<string> = []
  let current = resolved
  for (;;) {
    try {
      const real = await realpath(current)
      return pending.length === 0
        ? real
        : path.join(real, ...pending.toReversed())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return null
      pending.push(path.basename(current))
      current = parent
    }
  }
}

async function verifiedCwdOnDisk(
  cwd: string | undefined,
): Promise<string | null> {
  if (cwd === undefined || cwd.length === 0) return null
  try {
    const resolved = path.resolve(cwd)
    const info = await stat(resolved)
    if (!info.isDirectory()) return null
    return await realpath(resolved)
  } catch {
    return null
  }
}

function isStrictDescendantPath(candidate: string, parent: string) {
  const relative = path.relative(parent, candidate)
  return (
    relative.length > 0 &&
    relative !== "." &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

function isSameOrInsidePath(candidate: string, parent: string) {
  return candidate === parent || isStrictDescendantPath(candidate, parent)
}

function isSameOrAncestorPath(candidate: string, protectedPath: string) {
  return (
    candidate === protectedPath ||
    isStrictDescendantPath(protectedPath, candidate)
  )
}

async function resolveScratchScope(
  scope: TemporaryScratchScope | undefined,
): Promise<VerifiedScratchScope | undefined> {
  if (scope === undefined) return undefined
  const rawHome = scope.home?.trim()
  const home =
    rawHome !== undefined &&
    rawHome.length > 0 &&
    path.isAbsolute(rawHome) &&
    !rawHome.includes("\0") &&
    !rawHome.includes(SHELL_PID_PLACEHOLDER) &&
    !rawHome.includes(SHELL_SCRATCH_PLACEHOLDER)
      ? rawHome === "/"
        ? "/"
        : rawHome.replace(/\/+$/u, "")
      : undefined
  const realScratchRoots =
    scope.scratchDirs.length === 0
      ? []
      : [
          ...new Set(
            (
              await Promise.all(
                scope.scratchDirs.map(async (dir) => {
                  try {
                    return await realpath(path.resolve(dir))
                  } catch {
                    return null
                  }
                }),
              )
            ).filter((dir): dir is string => dir !== null && dir !== path.sep),
          ),
        ]
  if (realScratchRoots.length === 0 && home === undefined) return undefined
  const envEntries =
    realScratchRoots.length === 0
      ? []
      : await Promise.all(
          Object.entries(scope.envValues).map(async ([name, value]) => {
            if (value.length === 0) return null
            const canonical = await canonicalPathOnDisk(value)
            if (
              canonical === null ||
              !realScratchRoots.some((root) =>
                isSameOrInsidePath(canonical, root),
              )
            )
              return null
            return [name, value] as const
          }),
        )
  const envValues = Object.fromEntries(
    envEntries.filter(
      (entry): entry is readonly [string, string] => entry !== null,
    ),
  )
  const realProtectedPaths =
    realScratchRoots.length === 0
      ? []
      : [
          ...new Set(
            (
              await Promise.all(
                scope.protectedPaths.map((entry) => canonicalPathOnDisk(entry)),
              )
            ).filter((entry): entry is string => entry !== null),
          ),
        ]
  const realProtectedScratchSubtrees = realProtectedPaths.filter((entry) =>
    realScratchRoots.some((root) => isStrictDescendantPath(entry, root)),
  )
  const cwd = await verifiedCwdOnDisk(scope.cwd)
  return {
    cwd,
    home,
    realScratchRoots,
    realProtectedPaths,
    realProtectedScratchSubtrees,
    envValues,
  }
}

function pidPatternMatches(pattern: string, candidate: string) {
  const source = pattern
    .split(SHELL_PID_PLACEHOLDER)
    .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("[0-9]+")
  return new RegExp(`^${source}$`, "u").test(candidate)
}

function parseSafeRmOperands(words: ReadonlyArray<string | null>) {
  const operands: Array<{
    readonly raw: string
    readonly trailingSlash: boolean
  }> = []
  let pastOptions = false
  for (const word of words.slice(1)) {
    if (word === null) return null
    if (!pastOptions && word === "--") {
      pastOptions = true
      continue
    }
    if (!pastOptions && word.startsWith("--")) {
      if (!ALLOWED_RM_LONG_FLAGS.has(word)) return null
      continue
    }
    if (!pastOptions && word.startsWith("-") && word.length > 1) {
      if (!ALLOWED_RM_SHORT_FLAGS.test(word.slice(1))) return null
      continue
    }
    operands.push({
      raw: word,
      trailingSlash: word.length > 1 && word.endsWith("/"),
    })
  }
  return operands.length === 0 ? null : operands
}

async function isSafeScratchRmInvocation(
  invocation: ShellRmInvocation,
  verified: VerifiedScratchScope,
): Promise<boolean> {
  const operands = parseSafeRmOperands(invocation.words)
  if (operands === null) return false
  for (const operand of operands) {
    const raw = operand.raw
    if (
      raw.length === 0 ||
      raw === "/" ||
      raw === "." ||
      raw === ".." ||
      raw.includes("\0") ||
      raw.includes(SHELL_SCRATCH_PLACEHOLDER) ||
      raw.split("/").includes("..")
    )
      return false
    const trimmed = raw.replace(/\/+$/u, "")
    const tail = trimmed.slice(trimmed.lastIndexOf("/") + 1)
    if (trimmed.length === 0 || tail === "." || tail === "..") return false
    const invocationCwd = invocation.cwd
    if (!path.isAbsolute(raw) && invocationCwd === null) return false
    const resolved = path.isAbsolute(raw)
      ? path.resolve(raw)
      : path.resolve(invocationCwd ?? "/", raw)
    if (raw.includes(SHELL_PID_PLACEHOLDER)) {
      if (operand.trailingSlash) return false
      const dir = path.dirname(resolved)
      const base = path.basename(resolved)
      if (
        dir.includes(SHELL_PID_PLACEHOLDER) ||
        base.length === 0 ||
        base === "." ||
        base === ".."
      )
        return false
      const canonicalDir = await canonicalPathOnDisk(dir)
      if (canonicalDir === null) return false
      if (
        !verified.realScratchRoots.some((root) =>
          isSameOrInsidePath(canonicalDir, root),
        )
      )
        return false
      if (
        verified.realProtectedScratchSubtrees.some((subtree) =>
          isSameOrInsidePath(canonicalDir, subtree),
        )
      )
        return false
      const hitsProtected = (target: string) => {
        if (!isStrictDescendantPath(target, canonicalDir)) return false
        const firstSegment = path
          .relative(canonicalDir, target)
          .split(path.sep)[0]
        return (
          firstSegment !== undefined && pidPatternMatches(base, firstSegment)
        )
      }
      if (
        verified.realProtectedPaths.some(hitsProtected) ||
        verified.realScratchRoots.some(hitsProtected)
      )
        return false
      continue
    }
    if (operand.trailingSlash) {
      try {
        const stats = await lstat(resolved)
        if (stats.isSymbolicLink()) return false
      } catch {}
    }
    const canonical = await canonicalPathOnDisk(resolved)
    if (canonical === null) return false
    if (
      !verified.realScratchRoots.some((root) =>
        isStrictDescendantPath(canonical, root),
      )
    )
      return false
    if (
      verified.realProtectedPaths.some((protectedPath) =>
        isSameOrAncestorPath(canonical, protectedPath),
      ) ||
      verified.realProtectedScratchSubtrees.some((subtree) =>
        isSameOrInsidePath(canonical, subtree),
      ) ||
      verified.realScratchRoots.some((root) =>
        isSameOrAncestorPath(canonical, root),
      )
    )
      return false
  }
  return true
}

async function isSafeScratchExecutablePath(
  raw: string,
  cwd: string | null,
  verified: VerifiedScratchScope,
): Promise<boolean> {
  if (
    raw.length === 0 ||
    raw === "/" ||
    raw === "." ||
    raw === ".." ||
    raw.endsWith("/") ||
    raw.includes("\0") ||
    raw.includes(SHELL_PID_PLACEHOLDER) ||
    raw.includes(SHELL_SCRATCH_PLACEHOLDER) ||
    raw.split("/").includes("..")
  )
    return false
  const tail = raw.slice(raw.lastIndexOf("/") + 1)
  if (tail.length === 0 || tail === "." || tail === "..") return false
  if (!path.isAbsolute(raw) && cwd === null) return false
  const resolved = path.isAbsolute(raw)
    ? path.resolve(raw)
    : path.resolve(cwd ?? "/", raw)
  const canonical = await canonicalPathOnDisk(resolved)
  if (canonical === null) return false
  if (
    !verified.realScratchRoots.some((root) =>
      isStrictDescendantPath(canonical, root),
    )
  )
    return false
  if (
    verified.realProtectedPaths.some((protectedPath) =>
      isSameOrAncestorPath(canonical, protectedPath),
    ) ||
    verified.realProtectedScratchSubtrees.some((subtree) =>
      isSameOrInsidePath(canonical, subtree),
    ) ||
    verified.realScratchRoots.some((root) =>
      isSameOrAncestorPath(canonical, root),
    )
  )
    return false
  return true
}

const privilegedWrappers = new Set(["sudo", "doas", "su", "runuser", "chroot"])

function normalizeReuseRmPath(raw: string, cwd: string | null): string | null {
  if (
    raw.length === 0 ||
    raw === "/" ||
    raw === "." ||
    raw === ".." ||
    raw.includes("\0") ||
    raw.split("/").includes("..")
  )
    return null
  const trailingSlash = raw.length > 1 && raw.endsWith("/")
  if (raw === SHELL_SCRATCH_PLACEHOLDER) return null
  if (raw.startsWith(`${SHELL_SCRATCH_PLACEHOLDER}/`)) {
    const rest = path.posix.normalize(raw.slice(2))
    if (rest === "." || rest === ".." || rest.startsWith("../")) return null
    const clean = `${SHELL_SCRATCH_PLACEHOLDER}/${rest}`
    return trailingSlash && !clean.endsWith("/") ? `${clean}/` : clean
  }
  if (raw === "~") return "~"
  if (raw.startsWith("~/")) {
    const rest = path.posix.normalize(raw.slice(2))
    if (rest === "." || rest === ".." || rest.startsWith("../")) return null
    const clean = `~/${rest}`
    return trailingSlash && !clean.endsWith("/") ? `${clean}/` : clean
  }
  if (raw.startsWith("/")) {
    const clean = path.posix.normalize(raw)
    if (clean === "/") return null
    return trailingSlash && !clean.endsWith("/") ? `${clean}/` : clean
  }
  if (cwd === null) return null
  const resolved = path.resolve(cwd, raw)
  return trailingSlash && !resolved.endsWith("/") ? `${resolved}/` : resolved
}

function reuseKeyOfPart(input: {
  readonly reuseWords: ReadonlyArray<string | null> | undefined
  readonly cwd: string | null
  readonly unreadable: boolean
  readonly privileged: boolean
  readonly code: ReadonlyArray<string>
}): string | null {
  if (
    input.unreadable ||
    input.privileged ||
    input.code.length > 0 ||
    input.reuseWords === undefined ||
    input.reuseWords.length === 0
  )
    return null
  const words: Array<string> = []
  for (const word of input.reuseWords) {
    if (word === null) return null
    words.push(word)
  }
  const first = words[0]
  if (
    first === undefined ||
    first.length === 0 ||
    first === "." ||
    first === ".." ||
    first.split("/").includes("..")
  )
    return null
  let normalizedFirst = first
  if (first.startsWith(`${SHELL_SCRATCH_PLACEHOLDER}/`)) {
    const rest = path.posix.normalize(first.slice(2))
    if (rest === "." || rest === ".." || rest.startsWith("../")) return null
    normalizedFirst = `${SHELL_SCRATCH_PLACEHOLDER}/${rest}`
  } else if (
    !first.startsWith("/") &&
    first !== "~" &&
    !first.startsWith("~/") &&
    first !== SHELL_SCRATCH_PLACEHOLDER &&
    first.includes("/")
  ) {
    if (input.cwd === null) return null
    normalizedFirst = path.resolve(input.cwd, first)
  } else if (first.startsWith("~/")) {
    const rest = path.posix.normalize(first.slice(2))
    if (rest === "." || rest === ".." || rest.startsWith("../")) return null
    normalizedFirst = `~/${rest}`
  } else if (first.startsWith("/")) {
    normalizedFirst = path.posix.normalize(first)
  }
  const normalized: Array<string> = [normalizedFirst]
  if (programName(normalizedFirst) === "rm") {
    let pastOptions = false
    for (const word of words.slice(1)) {
      if (!pastOptions && word === "--") {
        pastOptions = true
        normalized.push(word)
        continue
      }
      if (!pastOptions && word.startsWith("-") && word.length > 1) {
        normalized.push(word)
        continue
      }
      const target = normalizeReuseRmPath(word, input.cwd)
      if (target === null) return null
      normalized.push(target)
    }
    return canonicalJson(normalized)
  }
  for (const word of words.slice(1)) normalized.push(word)
  return canonicalJson(normalized)
}

type RuleMatch = { readonly rule: CommandRule; readonly sure: boolean }

type Written = {
  readonly paths: ReadonlyArray<string>
  readonly unknown: boolean
  readonly functions: ReadonlyArray<string>
  readonly aliases: ReadonlyMap<string, string>
}

function aliasesIn(parts: ReadonlyArray<{ readonly words: CommandWords }>) {
  const aliases = new Map<string, string>()
  for (const part of parts) {
    if (part.words[0] !== "alias") continue
    for (const word of part.words.slice(1)) {
      const equals = word?.indexOf("=") ?? -1
      if (word !== null && word !== undefined && equals > 0)
        aliases.set(word.slice(0, equals), word.slice(equals + 1))
    }
  }
  return aliases
}

function literalWords(words: CommandWords) {
  return words.every((word): word is string => word !== null) ? words : null
}

function knownWords(words: CommandWords): ShellCommandWords {
  return words.filter((word) => word !== null)
}

function wasWritten(written: Written, word: string | null) {
  return word === null
    ? written.unknown
    : written.paths.some((path) => samePath(path, word))
}

function unreadablePart(source: string): CommandPart {
  return {
    text: source.trim(),
    words: ["bash", "-lc", source],
    wordOrigins: ["literal", "literal", "literal"],
    firstTrusted: true,
    unreadable: true,
    code: [],
    reuseKey: null,
  }
}

function commandParts(
  source: string,
  depth: number,
  outer: Written,
  scratch?: VerifiedScratchScope,
  privileged = false,
): Effect.Effect<ReadonlyArray<CommandPart>> {
  return Effect.gen(function* () {
    const read = yield* parsed(parseShellCommandParts, source)
    const found = Option.getOrNull(read)
    if (found === null) return [unreadablePart(source)]
    const aliases = aliasesIn(found.parts)
    const noScopeModifiers =
      found.functions.length === 0 &&
      outer.functions.length === 0 &&
      aliases.size === 0 &&
      outer.aliases.size === 0
    const inspection = !noScopeModifiers
      ? null
      : Option.getOrNull(
          yield* parsed(
            (text) =>
              inspectShellRmCommands(text, {
                initialCwd: scratch?.cwd ?? null,
                envValues: scratch?.envValues ?? {},
                home: scratch?.home,
              }),
            source,
          ),
        )
    const cleanInspection =
      inspection !== null && !inspection.disallowedEnvMutation
        ? inspection
        : null
    const canInspectScratch =
      scratch !== undefined &&
      scratch.realScratchRoots.length > 0 &&
      cleanInspection !== null &&
      !cleanInspection.hasSymlinkCommand &&
      !found.parts.some((part) => {
        const name = part.words[0] ? programName(part.words[0]) : undefined
        return (
          name === "ln" ||
          (name !== undefined &&
            runsCodeFrom(name) &&
            name !== "sh" &&
            name !== "bash" &&
            name !== "zsh")
        )
      }) &&
      !cleanInspection.commands.some((cmd) => {
        const first = cmd.words[0]?.value
        const name = first === undefined ? undefined : programName(first)
        return (
          name === "ln" ||
          (name !== undefined &&
            runsCodeFrom(name) &&
            name !== "sh" &&
            name !== "bash" &&
            name !== "zsh")
        )
      })
    const activeScratch = canInspectScratch ? scratch : undefined
    const remainingRm =
      activeScratch === undefined || cleanInspection === null
        ? []
        : [...cleanInspection.invocations]
    const remainingCommands =
      cleanInspection === null ? [] : [...cleanInspection.commands]
    const matchedParts = found.parts.map((part) => {
      let matchedCommand: ShellCommandInvocation | undefined
      const cmdIndex = remainingCommands.findIndex(
        (candidate) =>
          candidate.startIndex === part.startIndex &&
          candidate.text === part.text,
      )
      if (cmdIndex >= 0) {
        matchedCommand = remainingCommands.splice(cmdIndex, 1)[0]
      }
      const words: Array<string | null> = []
      const wordOrigins: Array<ShellWordOrigin | null> = []
      for (const [index, literal] of part.words.entries()) {
        if (literal !== null) {
          words.push(literal)
          wordOrigins.push("literal")
          continue
        }
        const expanded = matchedCommand?.words[index]
        if (
          expanded !== undefined &&
          expanded !== null &&
          (expanded.origin !== "scratch" || activeScratch !== undefined)
        ) {
          words.push(expanded.value)
          wordOrigins.push(expanded.origin)
          continue
        }
        words.push(null)
        wordOrigins.push(null)
      }
      const partName = words[0] ? programName(words[0]) : undefined
      let matchedInvocation: ShellRmInvocation | undefined
      if (partName === "rm" && activeScratch !== undefined) {
        const rmIndex = remainingRm.findIndex(
          (candidate) =>
            candidate.startIndex === part.startIndex &&
            candidate.text === part.text,
        )
        if (rmIndex >= 0) {
          matchedInvocation = remainingRm.splice(rmIndex, 1)[0]
        }
      }
      return {
        part,
        words,
        wordOrigins,
        matchedCommand,
        matchedInvocation,
      }
    })
    const written: Written = {
      paths: [
        ...outer.paths,
        ...found.written,
        ...(cleanInspection?.written ?? []),
        ...matchedParts.flatMap(({ words }) =>
          writtenBy(words).filter((word) => word !== null),
        ),
      ],
      unknown:
        outer.unknown ||
        found.writesUnknown ||
        matchedParts.some(({ words }) => writtenBy(words).includes(null)),
      functions: [...outer.functions, ...found.functions],
      aliases: new Map([...outer.aliases, ...aliases]),
    }
    const parts: Array<CommandPart> = []
    for (const entry of matchedParts) {
      parts.push(
        ...(yield* expandedPart({
          text: entry.part.text,
          words: entry.words,
          wordOrigins: entry.wordOrigins,
          rmWords: entry.matchedCommand?.rmWords,
          reuseWords: entry.matchedCommand?.reuseWords,
          cwd: entry.matchedCommand?.cwd ?? scratch?.cwd ?? null,
          input: entry.part.input,
          depth,
          written,
          privileged,
          scratch: activeScratch,
          homeScratch: cleanInspection !== null ? scratch : undefined,
          rmInvocation: entry.matchedInvocation,
        })),
      )
    }
    return parts
  })
}

function expandedPart(input: {
  readonly text: string
  readonly words: CommandWords
  readonly wordOrigins: ReadonlyArray<ShellWordOrigin | null>
  readonly rmWords?: ReadonlyArray<string | null> | undefined
  readonly reuseWords?: ReadonlyArray<string | null> | undefined
  readonly cwd: string | null
  readonly input: ShellCommandInput
  readonly depth: number
  readonly written: Written
  readonly privileged: boolean
  readonly scratch?: VerifiedScratchScope | undefined
  readonly homeScratch?: VerifiedScratchScope | undefined
  readonly rmInvocation?: ShellRmInvocation | undefined
}): Effect.Effect<ReadonlyArray<CommandPart>> {
  return Effect.gen(function* () {
    const program = input.words[0]
    let unreadable =
      program !== null &&
      program !== undefined &&
      program.includes("/") &&
      wasWritten(input.written, program)
    if (
      program !== null &&
      program !== undefined &&
      runsCodeFrom(program) &&
      input.words
        .slice(1)
        .some(
          (word) =>
            word !== null &&
            !word.startsWith("-") &&
            wasWritten(input.written, word),
        )
    )
      unreadable = true
    const code: Array<string> = []
    const nested: Array<CommandPart> = []
    const deeper = input.depth < wrapperDepthLimit
    const outerPrivileged =
      program !== null &&
      program !== undefined &&
      privilegedWrappers.has(programName(program))
    const isPrivileged = input.privileged || outerPrivileged
    const childScratch = isPrivileged ? undefined : input.scratch
    const openScript = (script: string | null) =>
      Effect.gen(function* () {
        if (script === null || !deeper) {
          unreadable = true
          return
        }
        const inner = yield* commandParts(
          script,
          input.depth + 1,
          input.written,
          childScratch ?? (isPrivileged ? undefined : input.homeScratch),
          isPrivileged,
        )
        nested.push(
          ...inner.map((part) =>
            part.unreadable ? { ...part, text: input.text } : part,
          ),
        )
      })
    const called = program === null || program === undefined ? "" : program
    const alias = input.written.aliases.get(called)
    if (alias !== undefined) {
      const rest = input.words.slice(1)
      yield* openScript(
        rest.every((word) => word !== null) ? [alias, ...rest].join(" ") : null,
      )
    }
    if (input.written.functions.includes(called) && input.words.length > 1) {
      if (deeper)
        nested.push(
          ...(yield* expandedPart({
            ...input,
            words: input.words.slice(1),
            wordOrigins: input.wordOrigins.slice(1),
            rmWords: input.rmWords?.slice(1),
            reuseWords: input.reuseWords?.slice(1),
            privileged: isPrivileged,
            rmInvocation: undefined,
            depth: input.depth + 1,
          })),
        )
      else unreadable = true
    }
    for (const inner of innerCommands(input.words)) {
      if (inner.kind === "command") {
        if (!deeper) {
          unreadable = true
          continue
        }
        const start = inner.start
        const innerOrigins: ReadonlyArray<ShellWordOrigin | null> =
          start === undefined
            ? inner.words.map((word) => (word === null ? null : "literal"))
            : inner.words.map((word, index) =>
                word === null
                  ? null
                  : (input.wordOrigins[start + index] ?? null),
              )
        const parentReuseWords = input.reuseWords
        const innerReuseWords =
          start === undefined || parentReuseWords === undefined
            ? undefined
            : inner.words.map((word, index) =>
                word === null
                  ? null
                  : (parentReuseWords[start + index] ?? null),
              )
        const parentRmWords = input.rmWords
        const innerRmWords =
          start === undefined || parentRmWords === undefined
            ? undefined
            : inner.words.map((word, index) =>
                word === null ? null : (parentRmWords[start + index] ?? null),
              )
        const innerFirst = inner.words[0]
        const innerRmInvocation: ShellRmInvocation | undefined =
          childScratch !== undefined &&
          start !== undefined &&
          innerFirst !== null &&
          innerFirst !== undefined &&
          programName(innerFirst) === "rm" &&
          innerRmWords !== undefined
            ? {
                startIndex: 0,
                text: input.text,
                cwd: input.cwd,
                words: innerRmWords,
              }
            : undefined
        nested.push(
          ...(yield* expandedPart({
            ...input,
            words: inner.words,
            wordOrigins: innerOrigins,
            rmWords: innerRmWords,
            reuseWords: innerReuseWords,
            privileged: isPrivileged,
            scratch: childScratch,
            rmInvocation: innerRmInvocation,
            depth: input.depth + 1,
          })),
        )
      } else if (inner.kind === "script") yield* openScript(inner.script)
      else if (inner.kind === "stdin") {
        if (input.input.kind === "script") yield* openScript(input.input.script)
        else if (input.input.kind === "stream") unreadable = true
      } else if (inner.kind === "file") {
        if (
          input.input.kind === "stream" ||
          wasWritten(input.written, inner.path)
        )
          unreadable = true
      } else if (inner.kind === "stdinCode") {
        if (input.input.kind === "script") {
          if (input.input.script === null) unreadable = true
          else code.push(input.input.script)
        } else if (input.input.kind === "stream") unreadable = true
      } else if (inner.kind === "code") {
        if (inner.code === null) unreadable = true
        else code.push(inner.code)
      } else unreadable = true
    }
    const activeScratch = input.scratch
    const activeRmInvocation = input.rmInvocation
    const safeScratchRm =
      !unreadable &&
      !isPrivileged &&
      code.length === 0 &&
      activeScratch !== undefined &&
      activeRmInvocation !== undefined
        ? yield* Effect.tryPromise(() =>
            isSafeScratchRmInvocation(activeRmInvocation, activeScratch),
          ).pipe(Effect.orElseSucceed(() => false))
        : false
    const firstOrigin = input.wordOrigins[0]
    const safeScratchExecutable =
      !unreadable &&
      !isPrivileged &&
      program !== null &&
      program !== undefined &&
      firstOrigin === "scratch" &&
      activeScratch !== undefined
        ? yield* Effect.tryPromise(() =>
            isSafeScratchExecutablePath(program, input.cwd, activeScratch),
          ).pipe(Effect.orElseSucceed(() => false))
        : false
    const firstTrusted =
      program === undefined
        ? true
        : program === null
          ? false
          : firstOrigin === "literal" || safeScratchExecutable
    const reuseKey = reuseKeyOfPart({
      reuseWords: input.reuseWords,
      cwd: input.cwd,
      unreadable,
      privileged: isPrivileged,
      code,
    })
    return [
      {
        text: input.text,
        words: input.words,
        wordOrigins: input.wordOrigins,
        firstTrusted,
        unreadable,
        safeScratchRm,
        code,
        reuseWords: input.reuseWords,
        reuseKey,
      },
      ...nested,
    ]
  })
}

function expandRuleWord(word: string, home: string | undefined) {
  if (home === undefined) return word
  if (word === "~") return home
  if (word.startsWith("~/"))
    return `${home === "/" ? "" : home}${word.slice(1)}`
  return word
}

function prefixMatch(
  prefix: ReadonlyArray<string>,
  words: CommandWords,
  home: string | undefined,
): "sure" | "maybe" | "no" {
  if (prefix.length === 0) return "no"
  for (const [index, rawWord] of prefix.entries()) {
    const word = expandRuleWord(rawWord, home)
    const said = words[index]
    if (said === null) return "maybe"
    if (said === undefined) return "no"
    if (
      said !== word &&
      (index > 0 ||
        word.includes("/") ||
        programName(said) !== word.toLowerCase())
    )
      return "no"
  }
  return "sure"
}

function matchingRules(
  rules: ReadonlyArray<CommandRule>,
  part: CommandPart,
  home: string | undefined,
) {
  const matches: Array<RuleMatch> = []
  for (const rule of rules) {
    const found = prefixMatch(rule.prefix, part.words, home)
    if (found !== "no") {
      matches.push({ rule, sure: found === "sure" })
      continue
    }
    const named = rule.prefix[0]
    if (
      rule.decision !== "allow" &&
      named !== undefined &&
      part.code.some((code) => codeNames(code, programName(named)))
    )
      matches.push({ rule, sure: false })
  }
  return matches
}

function forcedRm(words: ShellCommandWords) {
  const end = words.indexOf("--")
  return (end === -1 ? words : words.slice(0, end)).some(
    (word) =>
      word === "--force" ||
      (word.startsWith("-") && !word.startsWith("--") && word.includes("f")),
  )
}

const forcingFlagInCode =
  /(^|[\s"'`,([])(-[A-Za-z]*f[A-Za-z]*|--force)($|[\s"'`,)\]])/u

function dangerous(part: CommandPart) {
  const words = knownWords(part.words)
  const first = part.words[0]
  if (first === null || !part.firstTrusted) return true
  const program = first === undefined ? undefined : programName(first)
  return (
    (program === "rm" &&
      !part.safeScratchRm &&
      (forcedRm(words.slice(1)) || part.words.includes(null))) ||
    part.code.some(
      (code) => codeNames(code, "rm") && forcingFlagInCode.test(code),
    )
  )
}

function partDecision(input: {
  readonly part: CommandPart
  readonly rules: ReadonlyArray<CommandRule>
  readonly asksDangerous: boolean
  readonly home: string | undefined
}) {
  const matched = matchingRules(input.rules, input.part, input.home)
  if (
    matched.some((match) => match.sure && match.rule.decision === "forbidden")
  )
    return { matched, decision: "forbidden" as const }
  if (matched.some((match) => match.rule.decision !== "allow"))
    return { matched, decision: "ask" as const }
  if (
    !input.part.unreadable &&
    input.part.code.length === 0 &&
    matched.some((match) => match.sure && match.rule.decision === "allow")
  )
    return { matched, decision: "allow" as const }
  if (input.part.unreadable && input.rules.length > 0)
    return { matched, decision: "ask" as const }
  return {
    matched,
    decision:
      input.asksDangerous && dangerous(input.part)
        ? ("ask" as const)
        : ("allow" as const),
  }
}

function sourceDecisions(input: {
  readonly source: string
  readonly settings: SpacePermissionSettings
  readonly scratch?: VerifiedScratchScope | undefined
}) {
  return Effect.gen(function* () {
    const parts = yield* commandParts(
      input.source,
      0,
      {
        paths: [],
        unknown: false,
        functions: [],
        aliases: new Map(),
      },
      input.scratch,
    )
    return parts.map((part) => ({
      part,
      ...partDecision({
        part,
        rules: input.settings.commandRules,
        asksDangerous: input.settings.choice !== "full_access",
        home: input.scratch?.home,
      }),
    }))
  })
}

type CommandAsked = {
  readonly source: string
  readonly parts: ReadonlyArray<string>
}

export function commandPermission(input: {
  readonly commands: ReadonlyArray<string>
  readonly settings: SpacePermissionSettings
  readonly scratch?: TemporaryScratchScope | undefined
}) {
  return Effect.gen(function* () {
    const scratch =
      input.scratch === undefined
        ? undefined
        : yield* Effect.tryPromise(() =>
            resolveScratchScope(input.scratch),
          ).pipe(Effect.orElseSucceed(() => undefined))
    const forbidden: Array<CommandAsked> = []
    const asked: Array<CommandAsked> = []
    const reusableKeySet = new Set<string>()
    let reusableAll = true
    let byRule = false
    for (const source of input.commands) {
      const decisions = yield* sourceDecisions({
        source,
        settings: input.settings,
        scratch,
      })
      const partsDeciding = (decision: CommandPermissionDecision) => [
        ...new Set(
          decisions
            .filter((decided) => decided.decision === decision)
            .map((decided) => decided.part.text),
        ),
      ]
      const refused = partsDeciding("forbidden")
      if (refused.length > 0) forbidden.push({ source, parts: refused })
      const asking = partsDeciding("ask")
      if (asking.length > 0) asked.push({ source, parts: asking })
      for (const decided of decisions) {
        if (decided.decision !== "ask") continue
        if (decided.part.reuseKey === null) reusableAll = false
        else reusableKeySet.add(decided.part.reuseKey)
      }
      byRule ||= decisions.some(
        (decided) =>
          decided.decision === "ask" &&
          (decided.part.unreadable ||
            decided.matched.some((match) => match.rule.decision !== "allow")),
      )
    }
    if (forbidden.length > 0)
      return {
        decision: "forbidden" as const,
        asked: forbidden,
        byRule: true,
        reusableKeys: null,
      }
    if (asked.length > 0)
      return {
        decision: "ask" as const,
        asked,
        byRule,
        reusableKeys:
          reusableAll && reusableKeySet.size > 0
            ? [...reusableKeySet].toSorted()
            : null,
      }
    return {
      decision: "allow" as const,
      asked: [],
      byRule: false,
      reusableKeys: null,
    }
  })
}

export function askedCommandsText(input: {
  readonly commands: ReadonlyArray<string>
  readonly asked: ReadonlyArray<CommandAsked>
}) {
  return input.commands
    .map((source) => {
      const parts =
        input.asked.find((entry) => entry.source === source)?.parts ?? []
      return parts.length === 0 ||
        (parts.length === 1 && parts[0] === source.trim())
        ? source
        : `${parts.join(" and ")}, part of ${source}`
    })
    .join(", ")
}

const programsWithVerbs: ReadonlySet<string> = new Set([
  "apt",
  "apt-get",
  "brew",
  "bun",
  "cargo",
  "docker",
  "gh",
  "git",
  "go",
  "jj",
  "kubectl",
  "make",
  "npm",
  "outer",
  "pip",
  "pnpm",
  "systemctl",
  "uv",
  "yarn",
])

const placeSetters: ReadonlySet<string> = new Set([
  "cd",
  "export",
  "popd",
  "pushd",
  "set",
])

function runProgram(words: CommandWords) {
  const [first, next] = words
  if (first === null || first === undefined) return null
  const name = first.slice(first.lastIndexOf("/") + 1)
  if (name.length === 0) return null
  return programsWithVerbs.has(name.toLowerCase()) &&
    typeof next === "string" &&
    /^[a-z][a-z0-9:_-]*$/u.test(next)
    ? `${name} ${next}`
    : name
}

function listedNames(names: ReadonlyArray<string>) {
  if (names.length <= 1) return names.join("")
  const shown = names.length > 3 ? names.slice(0, 2) : names.slice(0, -1)
  const last =
    names.length > 3 ? `${names.length - 2} more` : names[names.length - 1]
  return `${shown.join(", ")} and ${last}`
}

export function commandSummary(input: {
  readonly source: string
  readonly asked: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const programs: Array<string> = []
    for (const text of input.asked.length === 0
      ? [input.source]
      : input.asked) {
      const read = Option.getOrNull(yield* parsed(parseShellCommandParts, text))
      for (const part of read?.parts ?? []) {
        const program = runProgram(part.words)
        if (program !== null && !programs.includes(program))
          programs.push(program)
      }
    }
    const running = programs.filter(
      (program) => !placeSetters.has(program.toLowerCase()),
    )
    const named = running.length === 0 ? programs : running
    return named.length === 0 ? "Run a command" : `Run ${listedNames(named)}`
  })
}

const rememberedPrefixLimit = 5

export function rememberCommandPrefixes(input: {
  readonly commands: ReadonlyArray<string>
  readonly settings: SpacePermissionSettings
  readonly scratch?: TemporaryScratchScope | undefined
}) {
  return Effect.gen(function* () {
    const scratch =
      input.scratch === undefined
        ? undefined
        : yield* Effect.tryPromise(() =>
            resolveScratchScope(input.scratch),
          ).pipe(Effect.orElseSucceed(() => undefined))
    const prefixes = new Map<string, ShellCommandWords>()
    for (const source of input.commands) {
      const decisions = yield* sourceDecisions({
        source,
        settings: input.settings,
        scratch,
      })
      if (
        decisions.some(
          (decided) =>
            decided.part.unreadable ||
            decided.matched.some((match) => match.rule.decision !== "allow"),
        )
      )
        return []
      for (const decided of decisions) {
        if (decided.decision !== "ask") continue
        const words = literalWords(decided.part.words)
        if (
          words === null ||
          decided.part.wordOrigins.some(
            (origin) => origin !== "literal" && origin !== "home",
          )
        )
          return []
        const remembered = words.map((word, index) => {
          if (decided.part.wordOrigins[index] !== "home") return word
          const canonical = decided.part.reuseWords?.[index]
          return canonical !== null &&
            canonical !== undefined &&
            !canonical.includes(SHELL_PID_PLACEHOLDER) &&
            !canonical.includes(SHELL_SCRATCH_PLACEHOLDER)
            ? canonical
            : word
        })
        prefixes.set(JSON.stringify(remembered), remembered)
      }
    }
    return prefixes.size > rememberedPrefixLimit ? [] : [...prefixes.values()]
  })
}
