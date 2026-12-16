import path from "node:path"
import { bashParserWasmFiles } from "#bash-parser-wasm"
import type { Node, Parser, Tree } from "web-tree-sitter"

export interface BashCommandMatch {
  candidate: string
  commandName: string
  pathKind: "file" | "directory"
  source: string
  start: number
  end: number
}

export interface BashCommandPattern {
  commandName: string
  source: string
  tokens: string[]
}

export type BashCommandScanResult =
  | {
      ok: true
      matches: BashCommandMatch[]
      patterns: BashCommandPattern[]
    }
  | {
      ok: false
      error: unknown
    }

type BashCommandToken = {
  text: string
  start: number
  end: number
}

type BashParserLoader = () => Promise<Parser>

const PATH_COMMANDS = new Map<string, "file" | "directory">([
  ["cat", "file"],
  ["cd", "directory"],
  ["chmod", "file"],
  ["chown", "file"],
  ["cp", "file"],
  ["du", "directory"],
  ["find", "directory"],
  ["ln", "file"],
  ["ls", "directory"],
  ["mkdir", "directory"],
  ["mv", "file"],
  ["rm", "file"],
  ["rmdir", "directory"],
  ["stat", "directory"],
  ["touch", "file"],
  ["tree", "directory"],
])

let parserLoader: BashParserLoader = loadBashParser
let parserPromise: Promise<Parser> | undefined

export async function scanBashCommand(
  command: string,
  options?: { readonly strict?: boolean },
): Promise<BashCommandScanResult> {
  try {
    if (process.env.OUTER_EXECUTION_ISOLATION === "isolated") {
      throw new Error(
        "The external WebAssembly bash parser is unavailable in confined execution.",
      )
    }
    const parser = await getParser()
    const tree = parser.parse(command)
    if (!tree) {
      throw new Error("Failed to parse bash command")
    }

    try {
      return scanTree(tree, parser, options)
    } finally {
      tree.delete()
    }
  } catch (error) {
    return {
      ok: false,
      error,
    }
  }
}

function scanTree(
  tree: Tree,
  parser: Parser,
  options?: { readonly strict?: boolean },
): BashCommandScanResult {
  if (
    options?.strict &&
    (tree.rootNode.hasError ||
      tree.rootNode.descendantsOfType([
        "function_definition",
        "variable_assignment",
        "subshell",
        "command_substitution",
        "process_substitution",
        "if_statement",
        "for_statement",
        "while_statement",
        "case_statement",
      ]).length > 0)
  ) {
    return {
      ok: false,
      error:
        "The command requires shell evaluation beyond literal command arguments.",
    }
  }
  return collectScan(tree.rootNode, arithmeticReading(parser))
}

function collectScan(
  rootNode: Node,
  arithmetic: ArithmeticReading,
): Extract<BashCommandScanResult, { ok: true }> {
  const matches: BashCommandMatch[] = []
  const patterns: BashCommandPattern[] = []

  for (const commandNode of rootNode.descendantsOfType("command")) {
    if (arithmetic(commandNode) !== null) continue
    const tokens = getCommandTokens(commandNode)
    if (tokens.length === 0) {
      continue
    }

    const rawCommandName = tokens[0]?.text
    if (!rawCommandName) {
      continue
    }
    const normalizedCommandName =
      rawCommandName
        .replace(/^['"]|['"]$/gu, "")
        .split("/")
        .pop() || rawCommandName

    const source = getCommandSource(commandNode)
    if (!source) {
      continue
    }

    patterns.push({
      commandName: normalizedCommandName,
      source,
      tokens: tokens.map((token) => token.text),
    })

    const fallbackKind = PATH_COMMANDS.get(normalizedCommandName) ?? "file"
    const argTokens = PATH_COMMANDS.has(normalizedCommandName)
      ? getPathArgumentTokens(normalizedCommandName, tokens)
      : tokens.slice(1)

    for (const token of argTokens) {
      const segment = extractPathCandidateSegment(token)
      if (!segment) {
        continue
      }

      matches.push({
        candidate: segment.candidate,
        commandName: normalizedCommandName,
        pathKind: guessPathKind(segment.candidate, fallbackKind),
        source,
        start: segment.start,
        end: segment.end,
      })
    }
  }

  for (const redirectNode of rootNode.descendantsOfType("file_redirect")) {
    if (arithmetic(redirectNode) !== null) continue
    const destinationNodes = redirectNode.namedChildren.filter(
      (child): child is Node =>
        child !== null && child.type !== "file_descriptor",
    )
    const commandNode =
      redirectNode.parent?.childForFieldName("body")?.type === "command"
        ? redirectNode.parent.childForFieldName("body")
        : redirectNode.parent
            ?.descendantsOfType("command")
            .filter(
              (candidate) => candidate.endIndex <= redirectNode.startIndex,
            )
            .sort((left, right) => right.endIndex - left.endIndex)[0]
    const rawCmd = commandNode
      ? getCommandTokens(commandNode)[0]?.text
      : undefined
    const commandName =
      rawCmd
        ?.replace(/^['"]|['"]$/gu, "")
        .split("/")
        .pop() || "redirect"

    for (const targetNode of destinationNodes) {
      const segment = extractPathCandidateSegment({
        text: targetNode.text,
        start: targetNode.startIndex,
        end: targetNode.endIndex,
      })
      if (!segment) continue

      matches.push({
        candidate: segment.candidate,
        commandName,
        pathKind: "file",
        source: redirectNode.parent?.text.trim() || redirectNode.text.trim(),
        start: segment.start,
        end: segment.end,
      })
    }
  }

  return {
    ok: true,
    matches,
    patterns,
  }
}

function getCommandTokens(commandNode: Node): BashCommandToken[] {
  const tokens: BashCommandToken[] = []

  for (let index = 0; index < commandNode.namedChildCount; index += 1) {
    const child = commandNode.namedChild(index)
    if (!child || child.type === "variable_assignment") {
      continue
    }

    tokens.push({
      text: child.text,
      start: child.startIndex,
      end: child.endIndex,
    })
  }

  return tokens
}

function getCommandSource(commandNode: Node): string {
  const sourceNode =
    commandNode.parent?.type === "redirected_statement"
      ? commandNode.parent
      : commandNode
  return sourceNode.text.trim()
}

function getPathArgumentTokens(
  commandName: string,
  tokens: BashCommandToken[],
): BashCommandToken[] {
  const args = tokens.slice(1)
  if (commandName === "find") {
    return getFindPathArgumentTokens(args)
  }

  return args.filter((token) => !token.text.startsWith("-"))
}

function getFindPathArgumentTokens(
  tokens: BashCommandToken[],
): BashCommandToken[] {
  const selected: BashCommandToken[] = []

  for (const token of tokens) {
    if (selected.length === 0 && token.text.startsWith("-")) {
      continue
    }

    if (
      token.text.startsWith("-") ||
      token.text === "!" ||
      token.text === "(" ||
      token.text === ")"
    ) {
      break
    }

    selected.push(token)
  }

  return selected
}

function extractPathCandidateSegment(token: BashCommandToken):
  | {
      candidate: string
      start: number
      end: number
    }
  | undefined {
  const text = token.text
  if (!text) {
    return undefined
  }

  const firstChar = text[0]
  const lastChar = text[text.length - 1]
  const isQuoted =
    text.length >= 2 &&
    ((firstChar === '"' && lastChar === '"') ||
      (firstChar === "'" && lastChar === "'"))

  if (!isQuoted) {
    if (!isPathLikeCandidate(text)) {
      return undefined
    }

    return {
      candidate: text,
      start: token.start,
      end: token.end,
    }
  }

  const inner = text.slice(1, -1)
  if (!inner) {
    return undefined
  }

  if (!isPathLikeCandidate(inner, firstChar !== "'")) {
    return undefined
  }

  return {
    candidate: inner,
    start: token.start + 1,
    end: token.end - 1,
  }
}

function isPathLikeCandidate(value: string, allowHomeAliases = true): boolean {
  return value.startsWith("/") || (allowHomeAliases && isHomeAliasedPath(value))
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

export type ShellCommandWords = ReadonlyArray<string>

const plainKinds = new Set([
  "program",
  "list",
  "pipeline",
  "command",
  "command_name",
  "word",
  "string",
  "string_content",
  "raw_string",
  "number",
  "concatenation",
])

const plainOperators = new Set(["&&", "||", ";", "|", '"', "'"])

async function withShellTree<A>(
  script: string,
  read: (tree: Tree, parser: Parser) => A | null,
): Promise<A | null> {
  if (process.env.OUTER_EXECUTION_ISOLATION === "isolated") return null
  const parser = await getParser()
  const tree = parser.parse(script)
  if (tree === null) return null
  try {
    return read(tree, parser)
  } finally {
    tree.delete()
  }
}

function readWithoutErrors<A>(read: (tree: Tree) => A | null) {
  return (tree: Tree) => (tree.rootNode.hasError ? null : read(tree))
}

type ArithmeticReading = (node: Node) => "pure" | "nested" | null

const substitutionKinds = ["command_substitution", "process_substitution"]

function arithmeticReading(parser: Parser): ArithmeticReading {
  const read = new Map<number, "pure" | "nested" | null>()
  const substitution = (node: Node) => {
    const known = read.get(node.id)
    if (known !== undefined) return known
    const found = arithmeticSubstitution(parser, node)
    read.set(node.id, found)
    return found
  }
  return (node) => {
    for (let parent = node.parent; parent !== null; parent = parent.parent)
      if (substitutionKinds.includes(parent.type)) return substitution(parent)
    return null
  }
}

function arithmeticSubstitution(parser: Parser, node: Node) {
  if (node.type !== "command_substitution" || !node.text.startsWith("$(("))
    return null
  const tree = parser.parse(`: ${node.text}`)
  if (tree === null) return null
  try {
    const expansion = tree.rootNode.hasError
      ? null
      : tree.rootNode.firstNamedChild?.lastNamedChild
    if (
      expansion?.type !== "arithmetic_expansion" ||
      expansion.text !== node.text
    )
      return null
    return expansion.descendantsOfType(substitutionKinds).length === 0
      ? "pure"
      : "nested"
  } finally {
    tree.delete()
  }
}

function errorsOnlyInArithmetic(root: Node, arithmetic: ArithmeticReading) {
  const stack: Array<Node> = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === undefined) break
    if (node.isError || node.isMissing) {
      if (arithmetic(node) !== "pure") return false
      continue
    }
    for (const child of node.children)
      if (child !== null && child.hasError) stack.push(child)
  }
  return true
}

export function parseShellPlainCommands(
  script: string,
): Promise<ReadonlyArray<ShellCommandWords> | null> {
  return withShellTree(script, readWithoutErrors(plainCommandsOf))
}

function plainCommandsOf(tree: Tree): ReadonlyArray<ShellCommandWords> | null {
  const commands: Array<Node> = []
  const stack: Array<Node> = [tree.rootNode]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === undefined) break
    if (node.isNamed) {
      if (!plainKinds.has(node.type)) return null
      if (
        (node.type === "word" || node.type === "number") &&
        !literalWordOrNumber(node)
      )
        return null
      if (node.type === "command") commands.push(node)
    } else if (!plainOperators.has(node.type) && node.type.trim().length > 0)
      return null
    for (const child of node.children) if (child !== null) stack.push(child)
  }
  const words: Array<ShellCommandWords> = []
  commands.sort((left, right) => left.startIndex - right.startIndex)
  for (const node of commands) {
    const command = plainCommand(node)
    if (command === null) return null
    words.push(command)
  }
  return words
}

export function parseShellLiteralCommands(
  script: string,
): Promise<ReadonlyArray<ShellCommandWords> | null> {
  return withShellTree(script, readWithoutErrors(literalCommandsOf))
}

function literalCommandsOf(tree: Tree): ReadonlyArray<ShellCommandWords> {
  const commands: Array<ShellCommandWords> = []
  const stack: Array<Node> = [tree.rootNode]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === undefined) break
    if (node.type === "command") {
      const command = literalCommand(node)
      if (command !== null) commands.push(command)
    }
    for (const child of node.namedChildren)
      if (child !== null) stack.push(child)
  }
  return commands
}

export interface ShellCommandPart {
  readonly startIndex: number
  readonly text: string
  readonly words: ReadonlyArray<string | null>
  readonly input: ShellCommandInput
}

export type ShellCommandInput =
  | { readonly kind: "inherited" }
  | { readonly kind: "script"; readonly script: string | null }
  | { readonly kind: "stream" }

export interface ShellCommandParse {
  readonly parts: ReadonlyArray<ShellCommandPart>
  readonly written: ReadonlyArray<string>
  readonly writesUnknown: boolean
  readonly functions: ReadonlyArray<string>
}

const partKinds = ["command", "declaration_command", "unset_command"]

const skippedPartChildren = new Set([
  "variable_assignment",
  "subshell",
  "file_redirect",
  "heredoc_redirect",
  "herestring_redirect",
  "regex",
])

const inputOperators = new Set(["<", "<&", "<>"])

const outputOperators = new Set([">", ">>", ">|", "&>", "&>>", ">&", "<>"])

export function parseShellCommandParts(
  script: string,
): Promise<ShellCommandParse | null> {
  return withShellTree(script, (tree, parser) => {
    const arithmetic = arithmeticReading(parser)
    return errorsOnlyInArithmetic(tree.rootNode, arithmetic)
      ? commandPartsOf(tree, arithmetic)
      : null
  })
}

function commandPartsOf(
  tree: Tree,
  arithmetic: ArithmeticReading,
): ShellCommandParse {
  const parts: Array<{
    readonly start: number
    readonly part: ShellCommandPart
  }> = []
  for (const node of tree.rootNode.descendantsOfType(partKinds)) {
    if (node === null || arithmetic(node) !== null) continue
    const part = commandPart(node)
    if (part !== null) parts.push({ start: node.startIndex, part })
  }
  const written: Array<string> = []
  let writesUnknown = false
  for (const redirect of tree.rootNode.descendantsOfType("file_redirect")) {
    if (
      redirect === null ||
      arithmetic(redirect) !== null ||
      !outputOperators.has(redirectOperator(redirect))
    )
      continue
    const target = redirect.namedChildren.find(
      (child): child is Node =>
        child !== null && child.type !== "file_descriptor",
    )
    if (target === undefined) continue
    const word = literalShellWord(target)
    if (word === null) writesUnknown = true
    else written.push(word)
  }
  const functions: Array<string> = []
  for (const definition of tree.rootNode.descendantsOfType(
    "function_definition",
  )) {
    const name = definition?.namedChildren.find(
      (child) => child?.type === "word",
    )
    if (name !== undefined && name !== null) functions.push(name.text)
  }
  return {
    parts: parts
      .sort((left, right) => left.start - right.start)
      .map((entry) => entry.part),
    written,
    writesUnknown,
    functions,
  }
}

function redirectOperator(redirect: Node) {
  for (const child of redirect.children)
    if (child !== null && !child.isNamed) return child.type
  return ""
}

const redirectNodeTypes = new Set([
  "file_redirect",
  "herestring_redirect",
  "heredoc_redirect",
])

function isAdjacentRedirectFd(node: Node, child: Node): boolean {
  if (child.type !== "number") return false
  const nextSibling = child.nextSibling
  if (
    nextSibling !== null &&
    redirectNodeTypes.has(nextSibling.type) &&
    child.endIndex === nextSibling.startIndex
  ) {
    return true
  }
  const parent = node.parent
  if (parent?.type === "redirected_statement") {
    for (const sibling of parent.namedChildren) {
      if (
        sibling !== null &&
        redirectNodeTypes.has(sibling.type) &&
        child.endIndex === sibling.startIndex
      ) {
        return true
      }
    }
  }
  return false
}

function commandPart(node: Node): ShellCommandPart | null {
  const words: Array<string | null> = []
  if (node.type !== "command") {
    const keyword = node.child(0)
    if (keyword === null || keyword.isNamed) return null
    words.push(keyword.text)
  }
  for (const child of node.namedChildren) {
    if (child === null || skippedPartChildren.has(child.type)) continue
    if (isAdjacentRedirectFd(node, child)) continue
    if (child.type === "command_name") {
      const name = child.namedChild(0)
      words.push(name === null ? null : literalShellWord(name))
      continue
    }
    words.push(literalShellWord(child))
  }
  if (
    node.type === "command" &&
    node.parent?.type === "redirected_statement" &&
    node.parent.childForFieldName("body")?.id === node.id
  ) {
    for (const sibling of node.parent.namedChildren) {
      if (sibling === null || sibling.type !== "file_redirect") continue
      const destinations = sibling.namedChildren.filter(
        (child): child is Node =>
          child !== null && child.type !== "file_descriptor",
      )
      for (const extra of destinations.slice(1)) {
        words.push(literalShellWord(extra))
      }
    }
  }
  return words.length === 0
    ? null
    : {
        startIndex: node.startIndex,
        text: node.text.trim(),
        words,
        input: commandInput(node),
      }
}

function redirectInput(redirect: Node): ShellCommandInput | undefined {
  if (redirect.type === "herestring_redirect") {
    const word = redirect.namedChild(redirect.namedChildCount - 1)
    return {
      kind: "script",
      script: word === null ? null : literalShellWord(word),
    }
  }
  if (redirect.type === "heredoc_redirect")
    return { kind: "script", script: heredocScript(redirect) }
  if (
    redirect.type === "file_redirect" &&
    inputOperators.has(redirectOperator(redirect))
  ) {
    const descriptor = redirect.namedChild(0)
    return descriptor?.type === "file_descriptor" && descriptor.text !== "0"
      ? undefined
      : { kind: "stream" }
  }
  return undefined
}

function heredocScript(redirect: Node): string | null {
  const start = redirect.namedChildren.find(
    (child) => child?.type === "heredoc_start",
  )
  const body = redirect.namedChildren.find(
    (child) => child?.type === "heredoc_body",
  )
  if (start === undefined || start === null) return null
  if (body === undefined || body === null) return ""
  const quoted = /['"\\]/u.test(start.text)
  if (quoted) return body.text
  return body.namedChildCount === 0 && !/[\\$`]/u.test(body.text)
    ? body.text
    : null
}

function commandInput(node: Node): ShellCommandInput {
  let found: ShellCommandInput | undefined
  for (const child of node.namedChildren) {
    const input = child === null ? undefined : redirectInput(child)
    if (input !== undefined) found = input
  }
  if (found !== undefined) return found
  let child: Node = node
  let direct = true
  for (
    let parent = node.parent;
    parent !== null;
    child = parent, parent = parent.parent
  ) {
    if (parent.type === "redirected_statement") {
      let redirected: ShellCommandInput | undefined
      for (const redirect of parent.namedChildren) {
        if (redirect === null || redirect.id === child.id) continue
        const input = redirectInput(redirect)
        if (input !== undefined) redirected = input
      }
      if (redirected !== undefined)
        return direct || redirected.kind !== "script"
          ? redirected
          : { kind: "stream" }
      continue
    }
    if (parent.type === "pipeline") {
      const first = parent.namedChildren.find((stage) => stage !== null)
      if (first !== undefined && first !== null && first.id !== child.id)
        return { kind: "stream" }
    }
    direct = false
  }
  return { kind: "inherited" }
}

function plainCommand(command: Node): ShellCommandWords | null {
  const words: Array<string> = []
  for (const child of command.namedChildren) {
    if (child === null) return null
    if (child.type === "command_name") {
      const word = child.namedChild(0)
      if (word?.type !== "word") return null
      words.push(word.text)
      continue
    }
    if (child.type === "word" || child.type === "number") {
      words.push(child.text)
      continue
    }
    if (child.type === "string" || child.type === "raw_string") {
      const quoted = quotedWord(child)
      if (quoted === null) return null
      words.push(quoted)
      continue
    }
    if (child.type !== "concatenation") return null
    let concatenated = ""
    for (const part of child.namedChildren) {
      if (part === null) return null
      if (part.type === "word" || part.type === "number")
        concatenated += part.text
      else {
        const quoted = quotedWord(part)
        if (quoted === null) return null
        concatenated += quoted
      }
    }
    if (concatenated.length === 0) return null
    words.push(concatenated)
  }
  return words
}

function literalCommand(command: Node): ShellCommandWords | null {
  const words: Array<string> = []
  let named = false
  for (const child of command.namedChildren) {
    if (child === null) continue
    if (child.type === "command_name") {
      const name = child.namedChild(0)
      const word = name === null ? null : literalShellWord(name)
      if (word === null) return null
      words.push(word)
      named = true
    } else if (named) {
      const word = literalShellWord(child)
      if (word !== null) words.push(word)
    }
  }
  return named ? words : null
}

function literalShellWord(node: Node): string | null {
  if (node.type === "word" || node.type === "number")
    return literalWordOrNumber(node) ? node.text : null
  if (node.type === "string" || node.type === "raw_string")
    return quotedWord(node)
  if (node.type !== "concatenation") return null
  let concatenated = ""
  for (const part of node.namedChildren) {
    const word = part === null ? null : literalShellWord(part)
    if (word === null) return null
    concatenated += word
  }
  return concatenated.length === 0 ? null : concatenated
}

function literalWordOrNumber(node: Node) {
  return (
    (node.type === "word" || node.type === "number") &&
    node.namedChildCount === 0 &&
    !node.text.startsWith("=") &&
    !/[{}*?[\]\\~^#$`]/u.test(node.text)
  )
}

function quotedWord(node: Node): string | null {
  if (node.type === "raw_string")
    return node.text.startsWith("'") && node.text.endsWith("'")
      ? node.text.slice(1, -1)
      : null
  if (node.type !== "string") return null
  if (node.namedChildren.some((part) => part?.type !== "string_content"))
    return null
  if (!node.text.startsWith('"') || !node.text.endsWith('"')) return null
  const inside = node.text.slice(1, -1)
  return /\\[$`"\\\n]/u.test(inside) ? null : inside
}

async function getParser(): Promise<Parser> {
  if (!parserPromise) {
    parserPromise = parserLoader().catch((error) => {
      parserPromise = undefined
      throw error
    })
  }

  return await parserPromise
}

async function loadBashParser(): Promise<Parser> {
  const { Language, Parser } = await import("web-tree-sitter")
  const wasm = bashParserWasmFiles()
  await Parser.init({
    locateFile() {
      return wasm.parser
    },
  })

  const language = await Language.load(wasm.language)
  const parser = new Parser()
  parser.setLanguage(language)
  return parser
}

export const SHELL_PID_PLACEHOLDER = "\u0001"
export const SHELL_SCRATCH_PLACEHOLDER = "\u0002"

export type ShellWordOrigin = "literal" | "scratch" | "home"

export interface ShellExpandedWord {
  readonly value: string
  readonly origin: ShellWordOrigin
}

export interface ShellCommandInvocation {
  readonly startIndex: number
  readonly text: string
  readonly cwd: string | null
  readonly words: ReadonlyArray<ShellExpandedWord | null>
  readonly rmWords: ReadonlyArray<string | null>
  readonly reuseWords: ReadonlyArray<string | null>
}

export interface ShellRmInvocation {
  readonly startIndex: number
  readonly text: string
  readonly cwd: string | null
  readonly words: ReadonlyArray<string | null>
}

export interface ShellRmInspection {
  readonly disallowedEnvMutation: boolean
  readonly hasSymlinkCommand: boolean
  readonly written: ReadonlyArray<string>
  readonly invocations: ReadonlyArray<ShellRmInvocation>
  readonly commands: ReadonlyArray<ShellCommandInvocation>
}

const PROTECTED_SCRATCH_VARIABLES = new Set([
  "TMPDIR",
  "OUTER_TASK_TEMPORARY",
  "OUTER_TASK_TEMPORARY_TARGET",
  "TMP",
  "TEMP",
  "HOME",
  "CDPATH",
])

const RESERVED_TRACKED_VARIABLES = new Set([
  ...PROTECTED_SCRATCH_VARIABLES,
  "IFS",
  "PWD",
  "OLDPWD",
  "PATH",
])

const CWD_MUTATING_BUILTINS = new Set(["cd", "pushd", "popd"])

const ENV_MUTATING_BUILTINS = new Set([
  "eval",
  "source",
  ".",
  "read",
  "mapfile",
  "readarray",
  "getopts",
  "let",
  "set",
  "trap",
  "declare",
  "local",
  "typeset",
  "unset",
  "export",
  "readonly",
  "exec",
])

function commandBaseName(word: string) {
  const slash = word.lastIndexOf("/")
  return slash === -1 ? word : word.slice(slash + 1)
}

function assignedVariableNamesOf(node: Node): Array<string> | null {
  if (node.type === "variable_assignment") {
    const name = node.childForFieldName("name")
    if (name?.type === "variable_name") return [name.text]
    if (name?.type === "subscript") {
      const target = name.childForFieldName("name")
      return target?.type === "variable_name" ? [target.text] : null
    }
    return null
  }
  if (node.type === "declaration_command" || node.type === "unset_command") {
    const names: Array<string> = []
    for (const child of node.namedChildren) {
      if (child === null) continue
      if (child.type === "variable_assignment") {
        const inner = assignedVariableNamesOf(child)
        if (inner === null) return null
        names.push(...inner)
      } else if (child.type === "variable_name") {
        names.push(child.text)
      } else if (child.type === "word") {
        const candidate = child.text.split("=")[0]
        if (
          candidate !== undefined &&
          candidate.length > 0 &&
          !candidate.startsWith("-")
        )
          names.push(candidate)
        else if (child.text !== "-v" && node.type === "declaration_command")
          return null
      } else {
        return null
      }
    }
    return names
  }
  return null
}

function isProtectedVarAssignment(node: Node): boolean {
  if (node.type === "variable_assignment") {
    const name = node.childForFieldName("name")?.text
    return name !== undefined && PROTECTED_SCRATCH_VARIABLES.has(name)
  }
  if (node.type === "declaration_command" || node.type === "unset_command") {
    for (const child of node.namedChildren) {
      if (child === null) continue
      const candidate =
        child.type === "variable_assignment"
          ? child.childForFieldName("name")?.text
          : child.type === "variable_name" || child.type === "word"
            ? child.text.split("=")[0]
            : undefined
      if (candidate !== undefined && PROTECTED_SCRATCH_VARIABLES.has(candidate))
        return true
    }
  }
  return false
}

type TrackedUserVar = {
  readonly expanded: ShellExpandedWord | null
  readonly rmValue: string | null
  readonly reuseValue: string | null
}

type WordExpansionMode =
  | {
      readonly kind: "command"
      readonly scratchEnv: ReadonlyMap<string, string>
      readonly userVars: ReadonlyMap<string, TrackedUserVar>
      readonly home: string | undefined
      readonly unquotedSplitUnsafe: boolean
    }
  | {
      readonly kind: "rm"
      readonly scratchEnv: ReadonlyMap<string, string>
      readonly userVars: ReadonlyMap<string, TrackedUserVar>
      readonly unquotedSplitUnsafe: boolean
    }
  | {
      readonly kind: "reuse"
      readonly scratchEnv: ReadonlyMap<string, string>
      readonly userVars: ReadonlyMap<string, TrackedUserVar>
      readonly unquotedSplitUnsafe: boolean
    }

function combineWordOrigins(
  left: ShellWordOrigin,
  right: ShellWordOrigin,
): ShellWordOrigin {
  if (left === "home" || right === "home") return "home"
  if (left === "scratch" || right === "scratch") return "scratch"
  return "literal"
}

function hasForbiddenSentinel(value: string) {
  return (
    value.includes("\0") ||
    value.includes(SHELL_PID_PLACEHOLDER) ||
    value.includes(SHELL_SCRATCH_PLACEHOLDER)
  )
}

function isPidExpansionNode(node: Node) {
  if (node.type === "simple_expansion") {
    const child = node.firstNamedChild
    return (
      node.text === "$$" &&
      child?.type === "special_variable_name" &&
      child.text === "$"
    )
  }
  if (node.type === "expansion" && node.namedChildCount === 1) {
    const child = node.firstNamedChild
    return (
      node.text === "${$}" &&
      child?.type === "special_variable_name" &&
      child.text === "$"
    )
  }
  return false
}

function plainVariableNameOf(node: Node): string | null {
  if (node.type === "simple_expansion") {
    const variable = node.firstNamedChild
    return variable?.type === "variable_name" &&
      node.text === `$${variable.text}`
      ? variable.text
      : null
  }
  if (node.type === "expansion" && node.namedChildCount === 1) {
    const variable = node.firstNamedChild
    return variable?.type === "variable_name" &&
      node.text === `\${${variable.text}}`
      ? variable.text
      : null
  }
  return null
}

function lookupVariable(
  name: string,
  mode: WordExpansionMode,
  quoted: boolean,
): ShellExpandedWord | null {
  if (mode.kind === "command") {
    if (name === "HOME") {
      if (mode.home === undefined || hasForbiddenSentinel(mode.home))
        return null
      if (!quoted && /[\s*?[\]\\]/u.test(mode.home)) return null
      return { value: mode.home, origin: "home" }
    }
    const user = mode.userVars.get(name)?.expanded
    if (user !== undefined && user !== null) {
      if (hasForbiddenSentinel(user.value)) return null
      if (!quoted && /[\s*?[\]\\]/u.test(user.value)) return null
      return user
    }
    const scratch = mode.scratchEnv.get(name)
    if (scratch === undefined || hasForbiddenSentinel(scratch)) return null
    if (!quoted && /[\s*?[\]\\]/u.test(scratch)) return null
    return { value: scratch, origin: "scratch" }
  }
  if (mode.kind === "rm") {
    const user = mode.userVars.get(name)?.rmValue
    if (user !== undefined && user !== null) {
      if (user.includes("\0") || user.includes(SHELL_SCRATCH_PLACEHOLDER))
        return null
      if (!quoted && /[\s*?[\]\\]/u.test(user)) return null
      return { value: user, origin: "scratch" }
    }
    const scratch = mode.scratchEnv.get(name)
    if (scratch === undefined || hasForbiddenSentinel(scratch)) return null
    if (!quoted && /[\s*?[\]\\]/u.test(scratch)) return null
    return { value: scratch, origin: "scratch" }
  }
  if (name === "HOME") return { value: "~", origin: "home" }
  const user = mode.userVars.get(name)?.reuseValue
  if (user !== undefined && user !== null) {
    if (user.includes("\0")) return null
    if (!quoted && /[\s*?[\]\\]/u.test(user)) return null
    return { value: user, origin: "scratch" }
  }
  const scratch = mode.scratchEnv.get(name)
  if (scratch === undefined || hasForbiddenSentinel(scratch)) return null
  if (!quoted && /[\s*?[\]\\]/u.test(scratch)) return null
  return { value: SHELL_SCRATCH_PLACEHOLDER, origin: "scratch" }
}

function expandLeadingTildeWord(
  text: string,
  mode: WordExpansionMode,
  allowBareTilde: boolean,
): ShellExpandedWord | null {
  if (mode.kind === "rm") return null
  if (text === "~") {
    if (!allowBareTilde) return null
    if (mode.kind === "reuse") return { value: "~", origin: "home" }
    if (mode.home === undefined || hasForbiddenSentinel(mode.home)) return null
    return { value: mode.home, origin: "home" }
  }
  if (!text.startsWith("~/")) return null
  const rest = text.slice(1)
  if (hasForbiddenSentinel(rest) || /[{}*?[\]\\~^$`]/u.test(rest)) return null
  if (mode.kind === "reuse") return { value: `~${rest}`, origin: "home" }
  if (mode.home === undefined || hasForbiddenSentinel(mode.home)) return null
  const prefix = mode.home === "/" ? "" : mode.home.replace(/\/+$/u, "")
  return { value: `${prefix}${rest}`, origin: "home" }
}

function expandWordWithMode(
  node: Node,
  mode: WordExpansionMode,
  allowLeadingTilde = true,
  allowBareTilde = true,
): ShellExpandedWord | null {
  if (node.type === "word" || node.type === "number") {
    if (node.namedChildCount > 0 || hasForbiddenSentinel(node.text)) return null
    if (allowLeadingTilde && node.text.startsWith("~"))
      return expandLeadingTildeWord(node.text, mode, allowBareTilde)
    if (node.text.startsWith("=") || /[{}*?[\]\\~^$`]/u.test(node.text))
      return null
    return { value: node.text, origin: "literal" }
  }
  if (node.type === "raw_string") {
    if (!node.text.startsWith("'") || !node.text.endsWith("'")) return null
    const inner = node.text.slice(1, -1)
    return hasForbiddenSentinel(inner)
      ? null
      : { value: inner, origin: "literal" }
  }
  if (node.type === "simple_expansion" || node.type === "expansion") {
    if (mode.unquotedSplitUnsafe) return null
    if (mode.kind !== "command" && isPidExpansionNode(node))
      return { value: SHELL_PID_PLACEHOLDER, origin: "scratch" }
    const name = plainVariableNameOf(node)
    return name === null ? null : lookupVariable(name, mode, false)
  }
  if (node.type === "string") {
    if (!node.text.startsWith('"') || !node.text.endsWith('"')) return null
    let result = ""
    let origin: ShellWordOrigin = "literal"
    for (const part of node.namedChildren) {
      if (part === null) return null
      if (part.type === "string_content") {
        if (
          hasForbiddenSentinel(part.text) ||
          /\\[$`"\\\n]|[$`]/u.test(part.text)
        )
          return null
        result += part.text
        continue
      }
      if (part.type === "simple_expansion" || part.type === "expansion") {
        if (mode.kind !== "command" && isPidExpansionNode(part)) {
          result += SHELL_PID_PLACEHOLDER
          origin = combineWordOrigins(origin, "scratch")
          continue
        }
        const name = plainVariableNameOf(part)
        if (name === null) return null
        const looked = lookupVariable(name, mode, true)
        if (looked === null) return null
        result += looked.value
        origin = combineWordOrigins(origin, looked.origin)
        continue
      }
      return null
    }
    return { value: result, origin }
  }
  if (node.type === "concatenation") {
    let result = ""
    let origin: ShellWordOrigin = "literal"
    let index = 0
    for (const part of node.namedChildren) {
      if (part === null) return null
      const expanded = expandWordWithMode(
        part,
        mode,
        allowLeadingTilde && index === 0,
        false,
      )
      if (expanded === null) return null
      result += expanded.value
      origin = combineWordOrigins(origin, expanded.origin)
      index += 1
    }
    if (result.length === 0) return null
    if (mode.kind === "rm" && result.startsWith("~")) return null
    return { value: result, origin }
  }
  return null
}

function commandExpandedEntries(
  node: Node,
  mode: WordExpansionMode,
): Array<ShellExpandedWord | null> {
  const words: Array<ShellExpandedWord | null> = []
  for (const child of node.namedChildren) {
    if (child === null || skippedPartChildren.has(child.type)) continue
    if (isAdjacentRedirectFd(node, child)) continue
    if (child.type === "command_name") {
      const name = child.namedChild(0)
      words.push(name === null ? null : expandWordWithMode(name, mode))
      continue
    }
    words.push(expandWordWithMode(child, mode))
  }
  return words
}

function assignmentOperator(
  node: Node,
  nameNode: Node,
  valueNode: Node | null,
) {
  for (const child of node.children) {
    if (child === null || child.isNamed) continue
    if (
      child.startIndex >= nameNode.endIndex &&
      (valueNode === null || child.endIndex <= valueNode.startIndex)
    )
      return child.type
  }
  return undefined
}

function sameTrackedUserVar(
  left: TrackedUserVar,
  right: TrackedUserVar | undefined,
) {
  return (
    right !== undefined &&
    left.rmValue === right.rmValue &&
    left.reuseValue === right.reuseValue &&
    left.expanded?.value === right.expanded?.value &&
    left.expanded?.origin === right.expanded?.origin
  )
}

function intersectUserEnv(
  left: ReadonlyMap<string, TrackedUserVar>,
  right: ReadonlyMap<string, TrackedUserVar>,
): ReadonlyMap<string, TrackedUserVar> {
  const out = new Map<string, TrackedUserVar>()
  for (const [key, value] of left) {
    if (sameTrackedUserVar(value, right.get(key))) out.set(key, value)
  }
  return out
}

function commandCouldMutateEnv(words: ReadonlyArray<string | null>): boolean {
  const first = words[0]
  if (first === null || first === undefined) return true
  const base = commandBaseName(first)
  if (ENV_MUTATING_BUILTINS.has(base)) return true
  if (base === "command" || base === "builtin") {
    const inner = words[1]
    if (inner === null || inner === undefined) return true
    const innerBase = commandBaseName(inner)
    if (ENV_MUTATING_BUILTINS.has(innerBase)) return true
    if (
      innerBase === "printf" &&
      words.slice(2).some((w) => w === null || w === "-v" || w.startsWith("-v"))
    )
      return true
  }
  if (
    base === "printf" &&
    words.slice(1).some((w) => w === null || w === "-v" || w.startsWith("-v"))
  )
    return true
  return false
}

function resolveCdTarget(
  words: ReadonlyArray<string | null>,
  cwd: string | null,
): string | null {
  let target: string | undefined
  let pastOptions = false
  for (const word of words.slice(1)) {
    if (word === null) return null
    if (!pastOptions && word === "--") {
      pastOptions = true
      continue
    }
    if (!pastOptions && (word === "-L" || word === "-P" || word === "-e"))
      continue
    if (!pastOptions && word.startsWith("-") && word !== "-") return null
    if (target !== undefined) return null
    target = word
  }
  if (target === undefined || target.length === 0 || target === "-") return null
  if (target.split("/").includes("..")) return null
  if (path.isAbsolute(target)) return path.resolve(target)
  return cwd === null ? null : path.resolve(cwd, target)
}

function isSafeTrackedScalar(value: string, allowLeadingTilde: boolean) {
  return (
    value.length > 0 &&
    !/[\s\0*?[\]\\]/u.test(value) &&
    (allowLeadingTilde || !value.startsWith("~")) &&
    !value.split("/").includes("..")
  )
}

function collectRmCommandsOf(
  tree: Tree,
  initialCwd: string | null,
  envValues: Readonly<Record<string, string>>,
  home: string | undefined,
): ShellRmInspection {
  const disallowed = (): ShellRmInspection => ({
    disallowedEnvMutation: true,
    hasSymlinkCommand: false,
    written: [],
    invocations: [],
    commands: [],
  })
  let unquotedSplitUnsafe = false
  for (const assignment of tree.rootNode.descendantsOfType([
    "variable_assignment",
    "declaration_command",
    "unset_command",
    "function_definition",
  ])) {
    if (
      assignment !== null &&
      (assignment.type === "function_definition" ||
        isProtectedVarAssignment(assignment))
    )
      return disallowed()
    if (assignment !== null) {
      const assigned = assignedVariableNamesOf(assignment)
      if (assigned === null || assigned.includes("IFS"))
        unquotedSplitUnsafe = true
    }
  }
  for (const loop of tree.rootNode.descendantsOfType([
    "for_statement",
    "select_statement",
  ])) {
    if (loop === null) continue
    const variable = loop.childForFieldName("variable")?.text
    if (variable !== undefined && PROTECTED_SCRATCH_VARIABLES.has(variable))
      return disallowed()
    if (variable === "IFS") unquotedSplitUnsafe = true
  }
  for (const cmd of tree.rootNode.descendantsOfType("command")) {
    if (cmd === null) continue
    const nameNode = cmd.childForFieldName("name")?.firstNamedChild
    if (nameNode?.text === "alias") return disallowed()
    if (
      nameNode !== null &&
      nameNode !== undefined &&
      commandBaseName(nameNode.text) === "env"
    ) {
      for (const child of cmd.namedChildren) {
        if (child === null || child.type === "command_name") continue
        if (
          child.text === "-i" ||
          child.text === "--ignore-environment" ||
          child.text === "-u" ||
          child.text === "--unset" ||
          child.text.startsWith("-u") ||
          child.text.startsWith("--unset=")
        )
          return disallowed()
        const eq = child.text.indexOf("=")
        if (
          eq > 0 &&
          PROTECTED_SCRATCH_VARIABLES.has(
            child.text.slice(0, eq).replace(/^['"]/u, ""),
          )
        )
          return disallowed()
      }
    }
  }

  type UserEnv = ReadonlyMap<string, TrackedUserVar>
  type WalkOutcome = {
    readonly cwdAfter: string | null
    readonly touchedCwd: boolean
    readonly envAfter: UserEnv
    readonly envOnSuccess: UserEnv
  }

  const baseEnv = new Map<string, string>(Object.entries(envValues))
  const invocations: Array<ShellRmInvocation> = []
  const commands: Array<ShellCommandInvocation> = []
  const written: Array<string> = []
  let hasSymlinkCommand = false

  const commandMode = (userVars: UserEnv): WordExpansionMode => ({
    kind: "command",
    scratchEnv: baseEnv,
    userVars,
    home,
    unquotedSplitUnsafe,
  })
  const rmMode = (userVars: UserEnv): WordExpansionMode => ({
    kind: "rm",
    scratchEnv: baseEnv,
    userVars,
    unquotedSplitUnsafe,
  })
  const reuseMode = (userVars: UserEnv): WordExpansionMode => ({
    kind: "reuse",
    scratchEnv: baseEnv,
    userVars,
    unquotedSplitUnsafe,
  })

  const recordRedirectWrites = (redirectNode: Node, userVars: UserEnv) => {
    if (
      redirectNode.type !== "file_redirect" ||
      !outputOperators.has(redirectOperator(redirectNode))
    )
      return
    const target = redirectNode.namedChildren.find(
      (child): child is Node =>
        child !== null && child.type !== "file_descriptor",
    )
    if (target === undefined) return
    const expanded = expandWordWithMode(target, commandMode(userVars))
    if (expanded !== null) written.push(expanded.value)
  }

  const applyAssignment = (
    node: Node,
    userVars: UserEnv,
  ): Map<string, TrackedUserVar> => {
    const next = new Map(userVars)
    const nameNode = node.childForFieldName("name")
    if (nameNode?.type === "subscript") {
      const base = nameNode.childForFieldName("name")
      if (base?.type === "variable_name") {
        next.delete(base.text)
        return next
      }
      next.clear()
      return next
    }
    if (nameNode?.type !== "variable_name") {
      next.clear()
      return next
    }
    const name = nameNode.text
    if (RESERVED_TRACKED_VARIABLES.has(name)) {
      next.delete(name)
      return next
    }
    const valueNode = node.childForFieldName("value")
    const op = assignmentOperator(node, nameNode, valueNode)
    if (op !== "=" || valueNode === null) {
      next.delete(name)
      return next
    }
    const expandedRaw = expandWordWithMode(valueNode, commandMode(next))
    const expanded =
      expandedRaw !== null && isSafeTrackedScalar(expandedRaw.value, false)
        ? expandedRaw
        : null
    const rmExpanded = expandWordWithMode(valueNode, rmMode(next))
    const rmValue =
      rmExpanded !== null && isSafeTrackedScalar(rmExpanded.value, false)
        ? rmExpanded.value
        : null
    const reuseExpanded = expandWordWithMode(valueNode, reuseMode(next))
    const reuseValue =
      reuseExpanded !== null && isSafeTrackedScalar(reuseExpanded.value, true)
        ? reuseExpanded.value
        : null
    if (expanded === null && rmValue === null && reuseValue === null) {
      next.delete(name)
      return next
    }
    next.set(name, { expanded, rmValue, reuseValue })
    return next
  }

  const applyDeclaration = (node: Node, userVars: UserEnv): UserEnv => {
    const keyword = node.children.find((c) => c !== null && !c.isNamed)?.type
    if (keyword !== "export" && keyword !== "readonly") return new Map()
    let next = new Map(userVars)
    for (const child of node.namedChildren) {
      if (child === null) continue
      if (child.type === "variable_assignment") {
        next = applyAssignment(child, next)
        continue
      }
      if (child.type === "variable_name") continue
      return new Map()
    }
    return next
  }

  const applyUnset = (node: Node, userVars: UserEnv): UserEnv => {
    const next = new Map(userVars)
    for (const child of node.namedChildren) {
      if (child === null) continue
      if (child.type === "variable_name") {
        next.delete(child.text)
        continue
      }
      if (child.type === "word" && child.text === "-v") continue
      return new Map()
    }
    return next
  }

  const clearedVarsIn = (node: Node, env: UserEnv): UserEnv => {
    if (env.size === 0) return env
    const next = new Map(env)
    const emptyEnv = new Map<string, TrackedUserVar>()
    for (const desc of node.descendantsOfType([
      "variable_assignment",
      "declaration_command",
      "unset_command",
      "for_statement",
      "select_statement",
      "command",
    ])) {
      if (desc === null) continue
      if (desc.type === "for_statement" || desc.type === "select_statement") {
        const variable = desc.childForFieldName("variable")?.text
        if (variable !== undefined) next.delete(variable)
        continue
      }
      if (desc.type === "command") {
        const words = commandExpandedEntries(desc, commandMode(emptyEnv)).map(
          (entry) => entry?.value ?? null,
        )
        if (commandCouldMutateEnv(words)) return new Map()
        continue
      }
      const names = assignedVariableNamesOf(desc)
      if (names === null) return new Map()
      for (const name of names) next.delete(name)
    }
    return next
  }

  const walkNestedCommands = (node: Node) => {
    let touched = false
    for (const desc of node.descendantsOfType("command")) {
      if (desc === null) continue
      const res = walk(desc, null, new Map())
      if (res.touchedCwd) touched = true
    }
    return touched
  }

  const walkSequence = (
    node: Node,
    cwd: string | null,
    env: UserEnv,
  ): WalkOutcome => {
    let currentCwd = cwd
    let anyTouched = false
    let currentEnv = env
    let lastEnvOnSuccess = env
    const named = node.namedChildren.filter((c): c is Node => c !== null)
    for (let index = 0; index < named.length; index++) {
      const child = named[index]
      if (child === undefined) continue
      const nextChild = named[index + 1]
      let isBackground = false
      for (const raw of node.children) {
        if (
          raw !== null &&
          !raw.isNamed &&
          raw.type === "&" &&
          raw.startIndex >= child.endIndex &&
          (nextChild === undefined || raw.endIndex <= nextChild.startIndex)
        ) {
          isBackground = true
          break
        }
      }
      if (isBackground) {
        walk(child, currentCwd, currentEnv)
        anyTouched = true
        currentCwd = null
        lastEnvOnSuccess = currentEnv
        continue
      }
      const res = walk(child, currentCwd, currentEnv)
      currentEnv = res.envAfter
      lastEnvOnSuccess = res.envOnSuccess
      if (res.touchedCwd) {
        anyTouched = true
        currentCwd = null
      } else currentCwd = res.cwdAfter
    }
    return {
      cwdAfter: currentCwd,
      touchedCwd: anyTouched,
      envAfter: currentEnv,
      envOnSuccess: named.length > 0 ? lastEnvOnSuccess : currentEnv,
    }
  }

  const walk = (node: Node, cwd: string | null, env: UserEnv): WalkOutcome => {
    if (node.type === "program" || node.type === "compound_statement")
      return walkSequence(node, cwd, env)
    if (node.type === "subshell") {
      walkSequence(node, cwd, env)
      return {
        cwdAfter: cwd,
        touchedCwd: false,
        envAfter: env,
        envOnSuccess: env,
      }
    }
    if (node.type === "redirected_statement") {
      const body = node.childForFieldName("body")
      for (const child of node.namedChildren) {
        if (child === null || child === body) continue
        recordRedirectWrites(child, env)
        walkNestedCommands(child)
      }
      return body === null
        ? {
            cwdAfter: cwd,
            touchedCwd: false,
            envAfter: env,
            envOnSuccess: env,
          }
        : walk(body, cwd, env)
    }
    if (node.type === "variable_assignment") {
      walkNestedCommands(node)
      const nextEnv = applyAssignment(node, env)
      return {
        cwdAfter: cwd,
        touchedCwd: false,
        envAfter: nextEnv,
        envOnSuccess: nextEnv,
      }
    }
    if (node.type === "variable_assignments") {
      walkNestedCommands(node)
      let nextEnv: UserEnv = env
      for (const child of node.namedChildren) {
        if (child === null) continue
        nextEnv =
          child.type === "variable_assignment"
            ? applyAssignment(child, nextEnv)
            : new Map()
      }
      return {
        cwdAfter: cwd,
        touchedCwd: false,
        envAfter: nextEnv,
        envOnSuccess: nextEnv,
      }
    }
    if (node.type === "declaration_command") {
      walkNestedCommands(node)
      const nextEnv = applyDeclaration(node, env)
      return {
        cwdAfter: cwd,
        touchedCwd: false,
        envAfter: nextEnv,
        envOnSuccess: nextEnv,
      }
    }
    if (node.type === "unset_command") {
      walkNestedCommands(node)
      const nextEnv = applyUnset(node, env)
      return {
        cwdAfter: cwd,
        touchedCwd: false,
        envAfter: nextEnv,
        envOnSuccess: nextEnv,
      }
    }
    if (node.type === "list") {
      const named = node.namedChildren.filter(
        (child): child is Node => child !== null,
      )
      const left = named[0]
      const right = named[1]
      if (left === undefined || right === undefined)
        return {
          cwdAfter: null,
          touchedCwd: true,
          envAfter: new Map(),
          envOnSuccess: new Map(),
        }
      let op = ""
      for (const child of node.children) {
        if (
          child !== null &&
          !child.isNamed &&
          child.startIndex >= left.endIndex &&
          child.endIndex <= right.startIndex
        ) {
          op = child.type
          break
        }
      }
      const leftRes = walk(left, cwd, env)
      if (op === "&&") {
        const rightRes = walk(right, leftRes.cwdAfter, leftRes.envOnSuccess)
        return {
          cwdAfter: rightRes.cwdAfter,
          touchedCwd: leftRes.touchedCwd || rightRes.touchedCwd,
          envAfter: intersectUserEnv(leftRes.envAfter, rightRes.envAfter),
          envOnSuccess: rightRes.envOnSuccess,
        }
      }
      if (op === "&") {
        const rightRes = walk(right, cwd, env)
        return {
          cwdAfter: null,
          touchedCwd: true,
          envAfter: rightRes.envAfter,
          envOnSuccess: rightRes.envOnSuccess,
        }
      }
      const rightStartCwd =
        op === "||" && !leftRes.touchedCwd
          ? cwd
          : op === ";" && !leftRes.touchedCwd
            ? cwd
            : null
      const rightRes = walk(right, rightStartCwd, leftRes.envAfter)
      const combinedEnv =
        op === ";"
          ? rightRes.envAfter
          : intersectUserEnv(leftRes.envAfter, rightRes.envAfter)
      return {
        cwdAfter: null,
        touchedCwd: leftRes.touchedCwd || rightRes.touchedCwd,
        envAfter: combinedEnv,
        envOnSuccess: op === ";" ? rightRes.envOnSuccess : combinedEnv,
      }
    }
    if (node.type === "command") {
      for (const child of node.namedChildren) {
        if (child === null) continue
        if (child.type === "file_redirect") recordRedirectWrites(child, env)
        walkNestedCommands(child)
      }
      const expanded = commandExpandedEntries(node, commandMode(env))
      const plainWords = expanded.map((entry) => entry?.value ?? null)
      const rmWords = commandExpandedEntries(node, rmMode(env)).map(
        (entry) => entry?.value ?? null,
      )
      const reuseWords = commandExpandedEntries(node, reuseMode(env)).map(
        (entry) => entry?.value ?? null,
      )
      const first = plainWords[0] ?? rmWords[0]
      const base =
        first === null || first === undefined
          ? undefined
          : commandBaseName(first)
      if (
        base === "ln" ||
        plainWords.some(
          (word) => word !== null && commandBaseName(word) === "ln",
        )
      )
        hasSymlinkCommand = true
      commands.push({
        startIndex: node.startIndex,
        text: node.text.trim(),
        cwd,
        words: expanded,
        rmWords,
        reuseWords,
      })
      const nextEnv = commandCouldMutateEnv(plainWords) ? new Map() : env
      if (base !== undefined && CWD_MUTATING_BUILTINS.has(base)) {
        return {
          cwdAfter: base === "cd" ? resolveCdTarget(plainWords, cwd) : null,
          touchedCwd: true,
          envAfter: nextEnv,
          envOnSuccess: nextEnv,
        }
      }
      if (
        (base === "command" || base === "builtin") &&
        plainWords[1] !== null &&
        plainWords[1] !== undefined &&
        CWD_MUTATING_BUILTINS.has(commandBaseName(plainWords[1]))
      ) {
        const innerBase = commandBaseName(plainWords[1])
        return {
          cwdAfter:
            innerBase === "cd"
              ? resolveCdTarget(plainWords.slice(1), cwd)
              : null,
          touchedCwd: true,
          envAfter: nextEnv,
          envOnSuccess: nextEnv,
        }
      }
      if (base === "rm") {
        invocations.push({
          startIndex: node.startIndex,
          text: node.text.trim(),
          cwd,
          words: rmWords,
        })
      }
      return {
        cwdAfter: cwd,
        touchedCwd: false,
        envAfter: nextEnv,
        envOnSuccess: nextEnv,
      }
    }
    const safeEnv = clearedVarsIn(node, env)
    let touched = false
    for (const desc of node.descendantsOfType("command")) {
      if (desc === null) continue
      const res = walk(desc, null, safeEnv)
      if (res.touchedCwd) touched = true
    }
    return {
      cwdAfter: null,
      touchedCwd: touched,
      envAfter: safeEnv,
      envOnSuccess: safeEnv,
    }
  }

  walk(tree.rootNode, initialCwd, new Map())
  return {
    disallowedEnvMutation: false,
    hasSymlinkCommand,
    written,
    invocations,
    commands,
  }
}

export function inspectShellRmCommands(
  script: string,
  input: {
    readonly initialCwd: string | null
    readonly envValues: Readonly<Record<string, string>>
    readonly home?: string | undefined
  },
): Promise<ShellRmInspection | null> {
  return withShellTree(
    script,
    readWithoutErrors((tree) =>
      collectRmCommandsOf(tree, input.initialCwd, input.envValues, input.home),
    ),
  )
}

export function __resetBashScannerForTests(): void {
  parserLoader = loadBashParser
  parserPromise = undefined
}

export function __setBashParserLoaderForTests(loader: BashParserLoader): void {
  parserLoader = loader
  parserPromise = undefined
}
