#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { checkAdapter } from "#holo/adapter-check"
import { loadAdapterPackage } from "#holo/adapter-load"
import {
  callHolo,
  HoloCallFailed,
  stopHolo,
  stopHoloAndWait,
} from "#holo/client"
import { runMcp } from "#holo/mcp"
import { COMMAND, VERSION } from "#holo/name"
import { runAgent } from "#holo/run"
import { BUILT_IN_ADAPTERS } from "#holo/core/core"
import {
  addInstalled,
  loadInstalled,
  readInstalled,
  removeInstalled,
} from "#holo/installed-adapters"
import { IDLE_MS, serve, servePlaces } from "#holo/serve"
import { Effect, Schema } from "effect"

const USAGE = `${COMMAND} ${VERSION}: version control for coding agents. Every agent works on a branch of its own; your folder changes only when you merge.

  ${COMMAND} run <branch> [--from <branch> [--version vN] | --line <name>] -- <agent> [args]
      Start an agent on its own branch, in a checkout of its own, with the files tool and a version saved each turn.
  ${COMMAND} ls                          List this repository's branches.
  ${COMMAND} merge <branch> [--preview] [--message <text>] [--line <name>] [--to head] [--resolve <path>=branch|folder]...
  ${COMMAND} versions <branch>           List a branch's versions.
  ${COMMAND} restore <branch> <vN|base> [paths...]
  ${COMMAND} save <branch> [--note <text>]
  ${COMMAND} pull <branch>               Bring a branch up to the repository as it is now.
  ${COMMAND} checkout <branch> [--from <branch> | --line <name>]   Print a branch's checkout, making it first.
  ${COMMAND} drop <branch>               Delete a branch, its versions and its checkout.
  ${COMMAND} prewarm [--force]           Run .holo/prewarm.sh once, so new checkouts start warm.
  ${COMMAND} mcp [--branch <name>]       Serve the files tool over stdio.
  ${COMMAND} serve | stop                Run or stop the host that holds holo's store.
  ${COMMAND} adapter add <package>       Use an adapter package (installed or a module's path) for its kind of repository.
  ${COMMAND} adapter remove <kind>       Stop using an added adapter.
  ${COMMAND} adapter ls                  List the adapters holo uses.
  ${COMMAND} adapter check <package>     Run every adapter operation's meaning against scratch repositories (git, jujutsu, a package or a path).

Global: --repo <dir> (the repository, the current folder by default), --home <dir> (holo's state).`

type Parsed = {
  readonly words: ReadonlyArray<string>
  readonly flags: ReadonlyMap<string, ReadonlyArray<string>>
  readonly rest: ReadonlyArray<string>
}

const BOOLEAN_FLAGS = new Set(["--preview", "--force", "--turn", "--help"])

const parse = (argv: ReadonlyArray<string>): Parsed => {
  const words: Array<string> = []
  const flags = new Map<string, Array<string>>()
  let at = 0
  while (at < argv.length) {
    const word = argv[at] ?? ""
    if (word === "--") return { words, flags, rest: argv.slice(at + 1) }
    if (word.startsWith("--")) {
      const equals = word.indexOf("=")
      const name = equals < 0 ? word : word.slice(0, equals)
      const inline = equals < 0 ? undefined : word.slice(equals + 1)
      const value = BOOLEAN_FLAGS.has(name)
        ? "true"
        : (inline ?? argv[at + 1] ?? "")
      flags.set(name, [...(flags.get(name) ?? []), value])
      at += BOOLEAN_FLAGS.has(name) || inline !== undefined ? 1 : 2
      continue
    }
    words.push(word)
    at += 1
  }
  return { words, flags, rest: [] }
}

const flag = (parsed: Parsed, name: string) =>
  parsed.flags.get(name)?.at(-1) ?? null
const has = (parsed: Parsed, name: string) => parsed.flags.has(name)

const FilesAnswerSchema = Schema.Struct({
  text: Schema.String,
  conflict: Schema.Boolean,
})

const files = (parsed: Parsed, branch: string | null, input: FilesCall) =>
  Effect.gen(function* () {
    const answer = Schema.decodeUnknownSync(FilesAnswerSchema)(
      yield* callHolo("files", {
        session: {
          dir: flag(parsed, "--repo") ?? process.cwd(),
          branchId: flag(parsed, "--branch-id"),
          branchName: branch,
          autoCreate: false,
        },
        input,
      }),
    )
    if (answer.conflict) process.exitCode = 2
    return answer.text
  })

type FilesCall = {
  action: string
  preview?: boolean
  options?: Record<string, string>
  paths?: Array<string>
  to?: string
  note?: string
  resolve?: Record<string, string>
}

const filesCall = (action: string): FilesCall => ({ action })

const withPaths = (input: FilesCall, paths: ReadonlyArray<string>) => {
  if (paths.length > 0) input.paths = [...paths]
}

const withResolutions = (input: FilesCall, parsed: Parsed) => {
  const given = resolutions(parsed)
  if (given !== undefined) input.resolve = given
}

const decodeText = Schema.decodeUnknownSync(Schema.String)

const needWord = (parsed: Parsed, at: number, what: string) =>
  parsed.words[at] === undefined
    ? Effect.fail(
        new HoloCallFailed({
          code: "usage",
          message: `Name ${what}.\n\n${USAGE}`,
        }),
      )
    : Effect.succeed(parsed.words[at] ?? "")

const resolutions = (parsed: Parsed) => {
  const given = parsed.flags.get("--resolve") ?? []
  if (given.length === 0) return undefined
  return Object.fromEntries(
    given.map((entry) => {
      const at = entry.lastIndexOf("=")
      return [entry.slice(0, at), entry.slice(at + 1)]
    }),
  )
}

const command = (parsed: Parsed) =>
  Effect.gen(function* () {
    const verb = parsed.words[0] ?? "help"
    switch (verb) {
      case "help":
        return USAGE
      case "version":
        return `${COMMAND} ${VERSION}`
      case "run": {
        const branch = yield* needWord(
          parsed,
          1,
          "the branch the agent works on, such as fix-login",
        )
        if (parsed.rest.length === 0)
          return yield* new HoloCallFailed({
            code: "usage",
            message: `Name the agent after --, such as holo run ${branch} -- claude.`,
          })
        const code = yield* runAgent({
          branch,
          repo: flag(parsed, "--repo") ?? process.cwd(),
          from: flag(parsed, "--from"),
          version: flag(parsed, "--version"),
          line: flag(parsed, "--line"),
          agent: parsed.rest,
        })
        process.exitCode = code
        return ""
      }
      case "ls": {
        const listed = Schema.decodeUnknownSync(
          Schema.Struct({
            repository: Schema.Struct({
              path: Schema.String,
              line: Schema.NullOr(Schema.String),
              head: Schema.String,
            }),
            branches: Schema.Array(
              Schema.Struct({
                name: Schema.String,
                changed: Schema.Number,
                checkout: Schema.NullOr(Schema.String),
                versions: Schema.Number,
                current: Schema.Boolean,
              }),
            ),
          }),
        )(
          yield* callHolo("ls", {
            dir: flag(parsed, "--repo") ?? process.cwd(),
          }),
        )
        const head = `${listed.repository.path} on ${listed.repository.line ?? "a detached commit"} at ${listed.repository.head.slice(0, 12)}`
        if (listed.branches.length === 0)
          return `${head}\nNo branches yet: holo run <branch> -- <agent> starts one.`
        return [
          head,
          ...listed.branches.map(
            (row) =>
              `${row.name.padEnd(24, " ")} ${String(row.changed).padStart(4, " ")} changed  ${String(row.versions).padStart(3, " ")} versions${row.current ? "" : "  behind"}${row.checkout === null ? "" : `  ${row.checkout}`}`,
          ),
        ].join("\n")
      }
      case "merge": {
        const branch = yield* needWord(parsed, 1, "the branch to merge")
        const options: Record<string, string> = {}
        const message = flag(parsed, "--message")
        const line = flag(parsed, "--line")
        const to = flag(parsed, "--to")
        if (message !== null) options.message = message
        if (line !== null) options.line = line
        if (to !== null) options.to = to
        const input = filesCall("merge")
        input.preview = has(parsed, "--preview")
        input.options = options
        withPaths(input, parsed.words.slice(2))
        withResolutions(input, parsed)
        return yield* files(parsed, branch, input)
      }
      case "versions":
        return yield* files(parsed, yield* needWord(parsed, 1, "the branch"), {
          action: "versions",
        })
      case "restore": {
        const branch = yield* needWord(parsed, 1, "the branch")
        const to = yield* needWord(
          parsed,
          2,
          "the version to go back to, such as v3, or base",
        )
        const input = filesCall("restore")
        input.to = to
        withPaths(input, parsed.words.slice(3))
        return yield* files(parsed, branch, input)
      }
      case "save": {
        if (has(parsed, "--turn"))
          return decodeText(
            yield* callHolo("save", {
              session: {
                dir: process.cwd(),
                branchId: flag(parsed, "--branch-id"),
                branchName: parsed.words[1] ?? null,
                autoCreate: false,
              },
              note: flag(parsed, "--note"),
              turn: true,
            }),
          )
        const note = flag(parsed, "--note")
        const input = filesCall("save")
        if (note !== null) input.note = note
        return yield* files(
          parsed,
          yield* needWord(parsed, 1, "the branch"),
          input,
        )
      }
      case "pull": {
        const input = filesCall("pull")
        withResolutions(input, parsed)
        return yield* files(
          parsed,
          yield* needWord(parsed, 1, "the branch"),
          input,
        )
      }
      case "drop":
        return yield* files(parsed, yield* needWord(parsed, 1, "the branch"), {
          action: "drop",
        })
      case "checkout": {
        const branch = yield* needWord(parsed, 1, "the branch")
        const opened = Schema.decodeUnknownSync(
          Schema.Struct({ dir: Schema.String }),
        )(
          yield* callHolo("open", {
            dir: flag(parsed, "--repo") ?? process.cwd(),
            name: branch,
            from: flag(parsed, "--from"),
            version: flag(parsed, "--version"),
            line: flag(parsed, "--line"),
          }),
        )
        return opened.dir
      }
      case "prewarm":
        return decodeText(
          yield* callHolo("prewarm", {
            dir: flag(parsed, "--repo") ?? process.cwd(),
            force: has(parsed, "--force"),
          }),
        )
      case "mcp":
        yield* runMcp({
          dir: process.cwd(),
          branchId: flag(parsed, "--branch-id"),
          branchName: flag(parsed, "--branch"),
          autoCreate: true,
        })
        return ""
      case "serve": {
        const seconds = Number(flag(parsed, "--idle-seconds") ?? Number.NaN)
        return yield* serve({
          idleMs: Number.isFinite(seconds) ? seconds * 1000 : IDLE_MS,
        })
      }
      case "adapter": {
        const action = parsed.words[1]
        if (action === "add") {
          const added = yield* addInstalled(
            yield* servePlaces,
            yield* needWord(parsed, 2, "the adapter package or its path"),
            process.cwd(),
          )
          yield* stopHoloAndWait
          return `holo uses ${added.title} (${added.kind}) from ${added.from}${added.replaced ? ", in place of the one added before" : ""}.`
        }
        if (action === "remove") {
          const kind = yield* needWord(parsed, 2, "the adapter's kind")
          const removed = yield* removeInstalled(yield* servePlaces, kind)
          if (removed) yield* stopHoloAndWait
          return removed
            ? `holo no longer uses the ${kind} adapter.`
            : `No added adapter is called ${kind}.`
        }
        if (action === "ls") {
          const places = yield* servePlaces
          const loaded = yield* loadInstalled(places)
          const listed =
            loaded.unreadable === null ? yield* readInstalled(places) : []
          return [
            ...(loaded.unreadable === null ? [] : [loaded.unreadable]),
            ...listed.map((entry) => {
              const why = loaded.missing.get(entry.kind)
              return `${entry.kind.padEnd(10)} ${entry.from}${why === undefined ? "" : ` (does not load: ${why})`}`
            }),
            ...BUILT_IN_ADAPTERS.map(
              (adapter) => `${adapter.kind.padEnd(10)} built in`,
            ),
          ].join("\n")
        }
        if (action !== "check")
          return yield* new HoloCallFailed({
            code: "usage",
            message: `${COMMAND} adapter takes add <package>, remove <kind>, ls or check <package>.`,
          })
        const { pack } = yield* loadAdapterPackage(
          yield* needWord(
            parsed,
            2,
            "the adapter: git, jujutsu, a package or a path",
          ),
          process.cwd(),
        )
        const outcomes = yield* checkAdapter(pack)
        const failed = outcomes.filter((outcome) => outcome.status === "failed")
        if (failed.length > 0) process.exitCode = 1
        return [
          ...outcomes.map(
            (outcome) =>
              `${outcome.status.padEnd(7)} ${outcome.name}: ${outcome.detail}`,
          ),
          failed.length === 0
            ? `The ${pack.adapter.kind} adapter means what holo needs of every operation it has.`
            : `The ${pack.adapter.kind} adapter failed ${String(failed.length)} of ${String(outcomes.length)} checks.`,
        ].join("\n")
      }
      case "stop":
        return (yield* stopHolo)
          ? "holo serve is stopping."
          : "holo serve is not running."
      default:
        return yield* new HoloCallFailed({
          code: "usage",
          message: `${COMMAND} has no command ${verb}.\n\n${USAGE}`,
        })
    }
  })

const parsed = parse(process.argv.slice(2))
const home = flag(parsed, "--home")
const socket = flag(parsed, "--socket")
if (home !== null) process.env.HOLO_HOME = home
if (socket !== null) process.env.HOLO_SOCKET = socket

const program = command(parsed).pipe(
  Effect.flatMap((text) =>
    Effect.sync(() => {
      if (text !== "" && text !== "stopped") process.stdout.write(`${text}\n`)
    }),
  ),
  Effect.catch((failure) =>
    Effect.sync(() => {
      process.stderr.write(`${COMMAND}: ${failure.message}\n`)
      process.exitCode = 1
    }),
  ),
)

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)), {
  disableErrorReporting: true,
})
