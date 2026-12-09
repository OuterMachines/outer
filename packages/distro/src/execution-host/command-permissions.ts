import type { SpacePermissionSettings } from "@outer/gate/contracts/space-place-permission"
import {
  parseShellCommandParts,
  type ShellCommandInput,
  type ShellCommandWords,
} from "@outer/tools/bash-scanner"
import { Effect, Option } from "effect"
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
  readonly unreadable: boolean
  readonly code: ReadonlyArray<string>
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
    unreadable: true,
    code: [],
  }
}

function commandParts(
  source: string,
  depth: number,
  outer: Written,
): Effect.Effect<ReadonlyArray<CommandPart>> {
  return Effect.gen(function* () {
    const read = yield* parsed(parseShellCommandParts, source)
    const found = Option.getOrNull(read)
    if (found === null) return [unreadablePart(source)]
    const written: Written = {
      paths: [
        ...outer.paths,
        ...found.written,
        ...found.parts.flatMap((part) =>
          writtenBy(part.words).filter((word) => word !== null),
        ),
      ],
      unknown:
        outer.unknown ||
        found.writesUnknown ||
        found.parts.some((part) => writtenBy(part.words).includes(null)),
      functions: [...outer.functions, ...found.functions],
      aliases: new Map([...outer.aliases, ...aliasesIn(found.parts)]),
    }
    const parts: Array<CommandPart> = []
    for (const part of found.parts)
      parts.push(
        ...(yield* expandedPart({
          text: part.text,
          words: part.words,
          input: part.input,
          depth,
          written,
        })),
      )
    return parts
  })
}

function expandedPart(input: {
  readonly text: string
  readonly words: CommandWords
  readonly input: ShellCommandInput
  readonly depth: number
  readonly written: Written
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
        nested.push(
          ...(yield* expandedPart({
            ...input,
            words: inner.words,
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
    return [
      { text: input.text, words: input.words, unreadable, code },
      ...nested,
    ]
  })
}

function prefixMatch(
  prefix: ReadonlyArray<string>,
  words: CommandWords,
): "sure" | "maybe" | "no" {
  if (prefix.length === 0) return "no"
  for (const [index, word] of prefix.entries()) {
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

function matchingRules(rules: ReadonlyArray<CommandRule>, part: CommandPart) {
  const matches: Array<RuleMatch> = []
  for (const rule of rules) {
    const found = prefixMatch(rule.prefix, part.words)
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
  if (first === null) return true
  const program = first === undefined ? undefined : programName(first)
  return (
    (program === "rm" &&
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
}) {
  const matched = matchingRules(input.rules, input.part)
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
}) {
  return Effect.gen(function* () {
    const parts = yield* commandParts(input.source, 0, {
      paths: [],
      unknown: false,
      functions: [],
      aliases: new Map(),
    })
    return parts.map((part) => ({
      part,
      ...partDecision({
        part,
        rules: input.settings.commandRules,
        asksDangerous: input.settings.choice !== "full_access",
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
}) {
  return Effect.gen(function* () {
    const forbidden: Array<CommandAsked> = []
    const asked: Array<CommandAsked> = []
    let byRule = false
    for (const source of input.commands) {
      const decisions = yield* sourceDecisions({
        source,
        settings: input.settings,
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
      byRule ||= decisions.some(
        (decided) =>
          decided.decision === "ask" &&
          (decided.part.unreadable ||
            decided.matched.some((match) => match.rule.decision !== "allow")),
      )
    }
    if (forbidden.length > 0)
      return { decision: "forbidden" as const, asked: forbidden, byRule: true }
    if (asked.length > 0) return { decision: "ask" as const, asked, byRule }
    return { decision: "allow" as const, asked: [], byRule: false }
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
}) {
  return Effect.gen(function* () {
    const prefixes = new Map<string, ShellCommandWords>()
    for (const source of input.commands) {
      const decisions = yield* sourceDecisions({
        source,
        settings: input.settings,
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
        if (words === null) return []
        prefixes.set(JSON.stringify(words), words)
      }
    }
    return prefixes.size > rememberedPrefixLimit ? [] : [...prefixes.values()]
  })
}
