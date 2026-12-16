export type CommandWord = string | null

export type CommandWords = ReadonlyArray<CommandWord>

type InnerCommand =
  | {
      readonly kind: "command"
      readonly words: CommandWords
      readonly start?: number | undefined
    }
  | { readonly kind: "script"; readonly script: string | null }
  | { readonly kind: "stdin" }
  | { readonly kind: "file"; readonly path: CommandWord }
  | { readonly kind: "code"; readonly code: string | null }
  | { readonly kind: "stdinCode" }
  | { readonly kind: "unknown" }

type OptionSpec = {
  readonly valued?: string
  readonly longValued?: ReadonlyArray<string>
}

type Operands =
  | { readonly kind: "found"; readonly at: number }
  | { readonly kind: "unknown" }

export function programName(word: string) {
  return word.slice(word.lastIndexOf("/") + 1).toLowerCase()
}

function programStem(word: string) {
  const name = programName(word)
  const dot = name.lastIndexOf(".")
  return dot > 0 && !/^\d/u.test(name.slice(dot + 1))
    ? name.slice(0, dot)
    : name
}

function operandsFrom(
  words: CommandWords,
  start: number,
  spec: OptionSpec,
): Operands {
  let index = start
  while (index < words.length) {
    const word = words[index]
    if (word === null || word === undefined) return { kind: "unknown" }
    if (word === "--") return { kind: "found", at: index + 1 }
    if (!word.startsWith("-") || word === "-") break
    if (word.startsWith("--")) {
      const name = word.slice(2)
      index += !name.includes("=") && spec.longValued?.includes(name) ? 2 : 1
      continue
    }
    const letter = word[1] ?? ""
    index +=
      word.length === 2 &&
      spec.valued !== undefined &&
      spec.valued.includes(letter)
        ? 2
        : 1
  }
  return { kind: "found", at: index }
}

function commandAfter(
  words: CommandWords,
  start: number,
  spec: OptionSpec,
  skipped = 0,
): ReadonlyArray<InnerCommand> {
  const found = operandsFrom(words, start, spec)
  if (found.kind === "unknown") return [{ kind: "unknown" }]
  const at = found.at + skipped
  if (at >= words.length) return []
  return [{ kind: "command", words: words.slice(at), start: at }]
}

const shellNames = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "mksh",
  "ash",
  "yash",
  "posh",
  "rbash",
  "fish",
  "tcsh",
  "csh",
])

const shellValued = new Set(["-o", "+o", "-O", "+O"])

const shellLongValued = new Set(["--rcfile", "--init-file", "--command"])

function shellInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  let index = 1
  let command = false
  let fromInput = false
  while (index < words.length) {
    const word = words[index]
    if (word === null || word === undefined) return [{ kind: "unknown" }]
    if (word === "--" || word === "-") {
      index += 1
      break
    }
    if (word.startsWith("--")) {
      const [name, value] = word.split("=", 2)
      if (name === "--command") {
        if (value !== undefined) return [{ kind: "script", script: value }]
        const script = words[index + 1]
        return [{ kind: "script", script: script ?? null }]
      }
      index += value === undefined && shellLongValued.has(name ?? "") ? 2 : 1
      continue
    }
    if (!word.startsWith("-") && !word.startsWith("+")) break
    if (shellValued.has(word)) {
      index += 2
      continue
    }
    const letters = word.slice(1)
    if (letters.includes("c") && word.startsWith("-")) command = true
    if (letters.includes("s") && word.startsWith("-")) fromInput = true
    index += 1
  }
  if (command) {
    const script = words[index]
    return script === undefined ? [] : [{ kind: "script", script }]
  }
  if (fromInput || index >= words.length) return [{ kind: "stdin" }]
  return [{ kind: "file", path: words[index] ?? null }]
}

function literalJoined(words: CommandWords) {
  return words.every((word): word is string => word !== null)
    ? words.join(" ")
    : null
}

function envInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  let index = 1
  while (index < words.length) {
    const word = words[index]
    if (word === null || word === undefined) return [{ kind: "unknown" }]
    if (word === "--") {
      index += 1
      break
    }
    if (word === "-S" || word === "--split-string") {
      const rest = literalJoined(words.slice(index + 1))
      return [{ kind: "script", script: rest }]
    }
    if (word.startsWith("--split-string=") || /^-S./u.test(word)) {
      const head = word.startsWith("-S")
        ? word.slice(2)
        : word.slice("--split-string=".length)
      const rest = literalJoined(words.slice(index + 1))
      return [
        {
          kind: "script",
          script: rest === null ? null : `${head} ${rest}`,
        },
      ]
    }
    if (word.startsWith("-")) {
      index += ["-u", "-C", "-P", "--unset", "--chdir"].includes(word) ? 2 : 1
      continue
    }
    const name = word.split("=")[0] ?? ""
    if (word.includes("=") && name.length > 0) {
      index += 1
      continue
    }
    break
  }
  return index >= words.length
    ? []
    : [{ kind: "command", words: words.slice(index), start: index }]
}

function xargsInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  let index = 1
  let replace: string | undefined
  while (index < words.length) {
    const word = words[index]
    if (word === null || word === undefined) return [{ kind: "unknown" }]
    if (word === "--") {
      index += 1
      break
    }
    if (!word.startsWith("-") || word === "-") break
    if (word === "-I") {
      const given = words[index + 1]
      if (given === null || given === undefined) return [{ kind: "unknown" }]
      replace = given
      index += 2
      continue
    }
    if (word.startsWith("-I")) replace = word.slice(2)
    else if (word === "-i" || word === "--replace") replace = "{}"
    else if (word.startsWith("-i")) replace = word.slice(2)
    else if (word.startsWith("--replace=")) replace = word.slice(10)
    index += ["-L", "-n", "-P", "-d", "-E", "-s", "-a"].includes(word) ? 2 : 1
  }
  const command: CommandWords =
    index >= words.length ? ["echo"] : words.slice(index)
  const replaced = command.map((word) =>
    replace !== undefined && word !== null && word.includes(replace)
      ? null
      : word,
  )
  return index >= words.length
    ? [{ kind: "command", words: [...replaced, null] }]
    : [{ kind: "command", words: [...replaced, null], start: index }]
}

const findRunners = new Set(["-exec", "-execdir", "-ok", "-okdir"])

function findInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const inner: Array<InnerCommand> = []
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index]
    if (word === null || word === undefined || !findRunners.has(word)) continue
    const command: Array<CommandWord> = []
    const commandStart = index + 1
    index += 1
    for (; index < words.length; index += 1) {
      const part = words[index]
      if (part === ";" || part === "+" || part === null || part === undefined)
        break
      command.push(part.includes("{}") ? null : part)
    }
    inner.push(
      command.length === 0
        ? { kind: "command", words: [null] }
        : { kind: "command", words: command, start: commandStart },
    )
  }
  return inner
}

function scriptOption(
  words: CommandWords,
  flags: ReadonlyArray<string>,
): ReadonlyArray<InnerCommand> | undefined {
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index]
    if (word === null || word === undefined) continue
    if (flags.includes(word))
      return [{ kind: "script", script: words[index + 1] ?? null }]
    for (const flag of flags)
      if (flag.startsWith("--") && word.startsWith(`${flag}=`))
        return [{ kind: "script", script: word.slice(flag.length + 1) }]
  }
  return undefined
}

function inlineCode(
  words: CommandWords,
  flags: ReadonlyArray<string>,
  clustered: ReadonlyArray<string>,
): ReadonlyArray<InnerCommand> {
  const code: Array<string> = []
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index]
    if (word === null || word === undefined) continue
    const flag =
      flags.includes(word) ||
      (word.startsWith("-") &&
        !word.startsWith("--") &&
        clustered.some((letter) => word.endsWith(letter)))
    if (flag) {
      const given = words[index + 1]
      if (given === null || given === undefined)
        return [{ kind: "code", code: null }]
      code.push(given)
      index += 1
      continue
    }
    const long = flags.find(
      (candidate) =>
        candidate.startsWith("--") && word.startsWith(`${candidate}=`),
    )
    if (long !== undefined) code.push(word.slice(long.length + 1))
  }
  return code.length === 0 ? [] : [{ kind: "code", code: code.join("\n") }]
}

function awkInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  let index = 1
  while (index < words.length) {
    const word = words[index]
    if (word === null || word === undefined)
      return [{ kind: "code", code: null }]
    if (word === "-f" || word.startsWith("--file")) return []
    if (word === "-e" || word === "--source")
      return [{ kind: "code", code: words[index + 1] ?? null }]
    if (word === "--") {
      index += 1
      break
    }
    if (!word.startsWith("-")) break
    index += word === "-F" || word === "-v" ? 2 : 1
  }
  const program = words[index]
  return program === undefined ? [] : [{ kind: "code", code: program }]
}

function sedInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const scripts = inlineCode(words, ["-e", "--expression"], [])
  if (scripts.length > 0) return scripts
  if (words.some((word) => word === "-f" || word?.startsWith("--file")))
    return []
  const found = operandsFrom(words, 1, { valued: "lE" })
  if (found.kind === "unknown") return [{ kind: "code", code: null }]
  const program = words[found.at]
  return program === undefined ? [] : [{ kind: "code", code: program }]
}

function gitInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const code: Array<string> = []
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index]
    if (word === null || word === undefined) continue
    if (word === "-c") {
      const setting = words[index + 1]
      if (setting === null || setting === undefined)
        return [{ kind: "code", code: null }]
      code.push(setting.slice(setting.indexOf("=") + 1))
      index += 1
    } else if (word.startsWith("--config-env=")) code.push(word)
  }
  return code.length === 0 ? [] : [{ kind: "code", code: code.join("\n") }]
}

function sourceInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const found = operandsFrom(words, 1, {})
  if (found.kind === "unknown") return [{ kind: "unknown" }]
  const path = words[found.at]
  return path === undefined ? [] : [{ kind: "file", path }]
}

function trapInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const found = operandsFrom(words, 1, {})
  if (found.kind === "unknown") return [{ kind: "unknown" }]
  const action = words[found.at]
  if (action === undefined || action === "-" || action === "") return []
  if (words.slice(1).some((word) => word === "-p" || word === "-l")) return []
  return [{ kind: "script", script: action }]
}

function aliasInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  return words.slice(1).flatMap((word): ReadonlyArray<InnerCommand> => {
    if (word === null) return [{ kind: "unknown" }]
    const equals = word.indexOf("=")
    return equals <= 0
      ? []
      : [{ kind: "script", script: word.slice(equals + 1) }]
  })
}

function watchInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const found = operandsFrom(words, 1, {
    valued: "nq",
    longValued: ["interval"],
  })
  if (found.kind === "unknown") return [{ kind: "unknown" }]
  const command = words.slice(found.at)
  if (command.length === 0) return []
  return words
    .slice(1, found.at)
    .some((word) => word === "-x" || word === "--exec")
    ? [{ kind: "command", words: command, start: found.at }]
    : [{ kind: "script", script: literalJoined(command) }]
}

function flockInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const option = scriptOption(words, ["-c", "--command"])
  if (option !== undefined) return option
  return commandAfter(words, 1, { valued: "wE", longValued: ["timeout"] }, 1)
}

function suInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const option = scriptOption(words, ["-c", "--command"])
  if (option !== undefined) return option
  const separator = words.indexOf("--")
  return separator === -1 || separator + 1 >= words.length
    ? [{ kind: "stdin" }]
    : [
        {
          kind: "command",
          words: words.slice(separator + 1),
          start: separator + 1,
        },
      ]
}

function scriptProgramInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const option = scriptOption(words, ["-c", "--command"])
  if (option !== undefined) return option
  return commandAfter(words, 1, { valued: "Ftc" }, 1)
}

function commandBuiltinInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  const found = operandsFrom(words, 1, {})
  if (found.kind === "unknown") return [{ kind: "unknown" }]
  if (words.slice(1, found.at).some((word) => word === "-v" || word === "-V"))
    return []
  return found.at >= words.length
    ? []
    : [{ kind: "command", words: words.slice(found.at), start: found.at }]
}

function hashInner(words: CommandWords): ReadonlyArray<InnerCommand> {
  return words.slice(1).some((word) => word === null || word.startsWith("-p"))
    ? [{ kind: "unknown" }]
    : []
}

function interpreter(spec: {
  readonly flags: ReadonlyArray<string>
  readonly clustered: ReadonlyArray<string>
  readonly valued: ReadonlyArray<string>
  readonly modules?: ReadonlyArray<string>
}) {
  return (words: CommandWords): ReadonlyArray<InnerCommand> => {
    const code = inlineCode(words, spec.flags, spec.clustered)
    if (code.length > 0) return code
    for (let index = 1; index < words.length; index += 1) {
      const word = words[index]
      if (word === null || word === undefined) return []
      if (word === "-") return [{ kind: "stdinCode" }]
      if (spec.modules?.includes(word) === true) return []
      if (!word.startsWith("-")) return []
      if (spec.valued.includes(word)) index += 1
    }
    return [{ kind: "stdinCode" }]
  }
}

const python = interpreter({
  flags: ["-c"],
  clustered: ["c"],
  valued: ["-W", "-X", "-Q"],
  modules: ["-m"],
})

const nodeInterpreter = interpreter({
  flags: ["-e", "--eval", "-p", "--print"],
  clustered: [],
  valued: ["-r", "--require", "--import", "--loader"],
})

const wrappers: ReadonlyMap<
  string,
  (words: CommandWords) => ReadonlyArray<InnerCommand>
> = new Map<string, (words: CommandWords) => ReadonlyArray<InnerCommand>>([
  ["env", envInner],
  ["command", commandBuiltinInner],
  ["builtin", (words) => commandAfter(words, 1, {})],
  ["exec", (words) => commandAfter(words, 1, { valued: "a" })],
  ["nohup", (words) => commandAfter(words, 1, {})],
  ["coproc", (words) => commandAfter(words, 1, {})],
  [
    "time",
    (words) =>
      commandAfter(words, 1, {
        valued: "fo",
        longValued: ["format", "output"],
      }),
  ],
  [
    "nice",
    (words) =>
      commandAfter(words, 1, { valued: "n", longValued: ["adjustment"] }),
  ],
  [
    "timeout",
    (words) =>
      commandAfter(
        words,
        1,
        { valued: "sk", longValued: ["signal", "kill-after"] },
        1,
      ),
  ],
  [
    "sudo",
    (words) =>
      words.some((word) => word === "-e" || word === "--edit")
        ? []
        : commandAfter(words, 1, {
            valued: "ughpCDrtTUR",
            longValued: [
              "user",
              "group",
              "host",
              "prompt",
              "close-from",
              "chdir",
              "role",
              "type",
              "command-timeout",
              "other-user",
              "chroot",
            ],
          }),
  ],
  ["doas", (words) => commandAfter(words, 1, { valued: "uC" })],
  [
    "stdbuf",
    (words) =>
      commandAfter(words, 1, {
        valued: "ioe",
        longValued: ["input", "output", "error"],
      }),
  ],
  [
    "ionice",
    (words) =>
      words.includes("-p")
        ? []
        : commandAfter(words, 1, {
            valued: "cn",
            longValued: ["class", "classdata"],
          }),
  ],
  [
    "chrt",
    (words) => (words.includes("-p") ? [] : commandAfter(words, 1, {}, 1)),
  ],
  [
    "taskset",
    (words) => (words.includes("-p") ? [] : commandAfter(words, 1, {}, 1)),
  ],
  ["setsid", (words) => commandAfter(words, 1, {})],
  ["caffeinate", (words) => commandAfter(words, 1, { valued: "tw" })],
  ["arch", (words) => commandAfter(words, 1, { valued: "de" })],
  [
    "xcrun",
    (words) =>
      words.some(
        (word) =>
          word === "-f" ||
          word === "--find" ||
          (word?.startsWith("--show") ?? false),
      )
        ? []
        : commandAfter(words, 1, { longValued: ["sdk", "toolchain"] }),
  ],
  ["unbuffer", (words) => commandAfter(words, 1, {})],
  [
    "chroot",
    (words) => {
      const inner = commandAfter(words, 1, {}, 1)
      return inner.length === 0 ? [{ kind: "stdin" }] : inner
    },
  ],
  ["busybox", (words) => commandAfter(words, 1, {})],
  ["xargs", xargsInner],
  ["find", findInner],
  ["watch", watchInner],
  ["flock", flockInner],
  ["su", suInner],
  ["runuser", suInner],
  ["script", scriptProgramInner],
  ["trap", trapInner],
  ["alias", aliasInner],
  ["hash", hashInner],
  [
    "eval",
    (words) => [{ kind: "script", script: literalJoined(words.slice(1)) }],
  ],
  ["source", sourceInner],
  [".", sourceInner],
  ["python", python],
  ["pypy", python],
  ["node", nodeInterpreter],
  ["nodejs", nodeInterpreter],
  ["bun", (words) => inlineCode(words, ["-e", "--eval", "-p", "--print"], [])],
  [
    "deno",
    (words) =>
      words[1] === "eval"
        ? [{ kind: "code", code: literalJoined(words.slice(2)) }]
        : [],
  ],
  [
    "perl",
    interpreter({ flags: ["-e", "-E"], clustered: ["e", "E"], valued: [] }),
  ],
  [
    "ruby",
    interpreter({ flags: ["-e"], clustered: ["e"], valued: ["-r", "-I"] }),
  ],
  ["php", interpreter({ flags: ["-r"], clustered: [], valued: ["-d", "-c"] })],
  ["lua", interpreter({ flags: ["-e"], clustered: [], valued: ["-l"] })],
  ["luajit", (words) => inlineCode(words, ["-e"], [])],
  [
    "osascript",
    interpreter({ flags: ["-e"], clustered: [], valued: ["-l", "-s"] }),
  ],
  ["rscript", (words) => inlineCode(words, ["-e"], [])],
  ["expect", (words) => inlineCode(words, ["-c"], [])],
  ["awk", awkInner],
  ["gawk", awkInner],
  ["mawk", awkInner],
  ["nawk", awkInner],
  ["sed", sedInner],
  ["gsed", sedInner],
  ["git", gitInner],
])

export function innerCommands(
  words: CommandWords,
): ReadonlyArray<InnerCommand> {
  const program = words[0]
  if (program === null || program === undefined) return []
  if (shellNames.has(programStem(program))) return shellInner(words)
  const name = programName(program)
  const wrapper =
    wrappers.get(name) ??
    (/^python\d/u.test(name) || /^pypy\d/u.test(name) ? python : undefined)
  return wrapper === undefined ? [] : wrapper(words)
}

const fileWriters = new Set(["cp", "mv", "install", "ln", "rsync"])

export function writtenBy(words: CommandWords): ReadonlyArray<CommandWord> {
  const program = words[0]
  if (program === null || program === undefined) return []
  const name = programName(program)
  if (name === "tee")
    return words
      .slice(1)
      .filter((word) => word === null || !word.startsWith("-"))
  if (fileWriters.has(name)) {
    const operands = words
      .slice(1)
      .filter((word) => word === null || !word.startsWith("-"))
    const target = operands.at(-1)
    return target === undefined ? [] : [target]
  }
  if (name === "curl" || name === "wget") {
    const written: Array<CommandWord> = []
    for (let index = 1; index < words.length; index += 1) {
      const word = words[index]
      if (word === "-o" || word === "--output" || word === "-O")
        written.push(words[index + 1] ?? null)
      else if (
        word?.startsWith("--output=") ||
        word?.startsWith("--output-document=")
      )
        written.push(word.slice(word.indexOf("=") + 1))
    }
    return written
  }
  return []
}

export function samePath(left: string, right: string) {
  const plain = (path: string) =>
    path
      .split("/")
      .filter((segment) => segment.length > 0 && segment !== ".")
      .join("/")
  return (
    plain(left) === plain(right) &&
    left.startsWith("/") === right.startsWith("/")
  )
}

const codeRunners = new Set([
  ...shellNames,
  "source",
  ".",
  "python",
  "node",
  "nodejs",
  "bun",
  "deno",
  "perl",
  "ruby",
  "php",
  "lua",
  "luajit",
  "osascript",
  "rscript",
  "expect",
  "awk",
  "gawk",
  "mawk",
  "nawk",
  "sed",
])

export function runsCodeFrom(word: string) {
  const name = programStem(word)
  return codeRunners.has(name) || /^python\d/u.test(programName(word))
}

export function codeNames(code: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
  return new RegExp(
    `(^|[^A-Za-z0-9_.-])${escaped}($|[^A-Za-z0-9_-])`,
    "iu",
  ).test(code)
}

function shellQuoted(word: string) {
  return /^[\w@%+=:,./-]+$/u.test(word)
    ? word
    : `'${word.replaceAll("'", `'\\''`)}'`
}

export function argvCommand(argv: ReadonlyArray<string>) {
  const [program, flag, script] = argv
  return argv.length === 3 &&
    program !== undefined &&
    script !== undefined &&
    (flag === "-c" || flag === "-lc") &&
    shellNames.has(programStem(program))
    ? script
    : argv.map(shellQuoted).join(" ")
}
