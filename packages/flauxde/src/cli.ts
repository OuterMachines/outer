#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Data, Effect, Schema, type Scope } from "effect"
import { FileSystem } from "effect/FileSystem"
import { parseArgs } from "node:util"
import manifest from "#flauxde/manifest" with { type: "json" }
import {
  parseScript,
  ScriptActionSchema,
  ScriptRulesSchema,
  serveScriptedModel,
  type ScriptAction,
  type ScriptedModelOptions,
  type ScriptedModelServer,
} from "#flauxde/server"
import { CONTROL_PATH, harnessEnvironment } from "#flauxde/endpoints"

const USAGE = `flauxde ${manifest.version}: a fake model server for testing coding agents

Usage:
  flauxde serve [options]                  Serve until stopped
  flauxde exec [options] -- <command> ...  Serve while <command> runs, with its
                                           model base URLs pointed here
  flauxde version

Options:
  --port <n>                 Port to listen on (serve: 4010, exec: any free port)
  --host <address>           Address to listen on (default 127.0.0.1)
  --script <script>          Reply script for every conversation, in the
                             model-script language: "say hi; tool Bash {...}"
  --fixture <file.json>      Reply script as a JSON array of actions
  --rules <file.json>        Rules that pick a reply by what a request holds
  --hold                     Hold every request until it is answered through
                             POST ${CONTROL_PATH}/respond
  --model <id>               A model to list (repeatable)
  --tag-header <tag=header>  Record a request header as a tag (repeatable)
  --requests <file.json>     Write every request received to this file on exit
  --no-control               Serve no control API under ${CONTROL_PATH}

A prompt line "model-script: <script>" scripts that conversation's replies.
`

class UsageError extends Data.TaggedError("UsageError")<{
  readonly message: string
}> {}

const PortSchema = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 0, maximum: 65535 }),
)

type Command =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | {
      readonly kind: "serve" | "exec"
      readonly options: ScriptedModelOptions
      readonly requestsFile: string | undefined
      readonly command: ReadonlyArray<string>
    }

const usage = (message: string) => new UsageError({ message })

const readJson = <S extends Schema.Top & { readonly DecodingServices: never }>(
  file: string,
  schema: S,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const text = yield* fs.readFileString(file)
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
      text,
    )
  }).pipe(
    Effect.mapError((cause) =>
      usage(`${file} could not be read: ${String(cause)}`),
    ),
  )

const scriptFrom = (text: string) => {
  const parsed = parseScript(text)
  return "invalid" in parsed
    ? Effect.fail(usage(`--script ${parsed.invalid}`))
    : Effect.succeed(parsed.actions)
}

const tagHeadersFrom = (pairs: ReadonlyArray<string>) =>
  Effect.forEach(pairs, (pair) => {
    const at = pair.indexOf("=")
    return at <= 0 || at === pair.length - 1
      ? Effect.fail(usage(`--tag-header ${pair} is not <tag>=<header>`))
      : Effect.succeed([pair.slice(0, at), pair.slice(at + 1)] as const)
  }).pipe(Effect.map((entries) => Object.fromEntries(entries)))

const parseCommand = (
  argv: ReadonlyArray<string>,
): Effect.Effect<Command, UsageError, FileSystem> =>
  Effect.gen(function* () {
    const separator = argv.indexOf("--")
    const own = separator === -1 ? argv : argv.slice(0, separator)
    const command = separator === -1 ? [] : argv.slice(separator + 1)
    const parsed = yield* Effect.try({
      try: () =>
        parseArgs({
          args: [...own],
          allowPositionals: true,
          allowNegative: true,
          options: {
            port: { type: "string" },
            host: { type: "string" },
            script: { type: "string" },
            fixture: { type: "string" },
            rules: { type: "string" },
            hold: { type: "boolean" },
            model: { type: "string", multiple: true },
            "tag-header": { type: "string", multiple: true },
            requests: { type: "string" },
            control: { type: "boolean", default: true },
            help: { type: "boolean", short: "h" },
            version: { type: "boolean", short: "v" },
          },
        }),
      catch: (cause) =>
        usage(cause instanceof Error ? cause.message : String(cause)),
    })
    const [verb, ...extra] = parsed.positionals
    if (parsed.values.version === true || verb === "version")
      return { kind: "version" } satisfies Command
    if (parsed.values.help === true || verb === undefined || verb === "help")
      return { kind: "help" } satisfies Command
    if (verb !== "serve" && verb !== "exec")
      return yield* usage(`flauxde has no command "${verb}"`)
    if (extra.length > 0)
      return yield* usage(
        `flauxde ${verb} takes no ${extra.join(" ")}; put a command after --`,
      )
    if (verb === "exec" && command.length === 0)
      return yield* usage("flauxde exec needs a command after --")
    if (verb === "serve" && command.length > 0)
      return yield* usage("flauxde serve runs no command; use flauxde exec")
    if (
      parsed.values.script !== undefined &&
      parsed.values.fixture !== undefined
    )
      return yield* usage("Give --script or --fixture, not both")
    const port =
      parsed.values.port === undefined
        ? verb === "serve"
          ? 4010
          : 0
        : yield* Schema.decodeUnknownEffect(PortSchema)(
            parsed.values.port,
          ).pipe(
            Effect.mapError(() =>
              usage(`--port ${parsed.values.port} is not a port`),
            ),
          )
    const script: ReadonlyArray<ScriptAction> | undefined =
      parsed.values.script !== undefined
        ? yield* scriptFrom(parsed.values.script)
        : parsed.values.fixture !== undefined
          ? yield* readJson(
              parsed.values.fixture,
              Schema.Array(ScriptActionSchema),
            )
          : undefined
    const rules =
      parsed.values.rules === undefined
        ? undefined
        : yield* readJson(parsed.values.rules, ScriptRulesSchema)
    const options: ScriptedModelOptions = {
      port,
      hostname: parsed.values.host ?? "127.0.0.1",
      hold: parsed.values.hold === true,
      control: parsed.values.control,
      tagHeaders: yield* tagHeadersFrom(parsed.values["tag-header"] ?? []),
      script,
      rules,
      models: parsed.values.model,
    }
    return {
      kind: verb,
      options,
      requestsFile: parsed.values.requests,
      command,
    } satisfies Command
  })

const writeRequestsOnExit = (
  server: ScriptedModelServer,
  file: string | undefined,
) =>
  file === undefined
    ? Effect.void
    : Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const fs = yield* FileSystem
          const requests = yield* server.requests
          yield* fs.writeFileString(
            file,
            `${JSON.stringify(requests, null, 2)}\n`,
          )
        }).pipe(
          Effect.catch((cause) =>
            Effect.sync(() =>
              process.stderr.write(
                `flauxde could not write ${file}: ${String(cause)}\n`,
              ),
            ),
          ),
        ),
      )

const runChild = (command: ReadonlyArray<string>, baseUrl: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () =>
        Bun.spawn([...command], {
          stdio: ["inherit", "inherit", "inherit"],
          env: { ...process.env, ...harnessEnvironment(baseUrl) },
        }),
      catch: (cause) =>
        usage(
          `${command[0] ?? ""} could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    }),
    (child) =>
      Effect.gen(function* () {
        if (child.exitCode !== null || child.signalCode !== null) return
        child.kill("SIGTERM")
        const exited = yield* Effect.promise(() => child.exited).pipe(
          Effect.timeoutOption("5 seconds"),
        )
        if (exited._tag === "None" && child.exitCode === null) {
          child.kill("SIGKILL")
          yield* Effect.promise(() => child.exited).pipe(
            Effect.timeoutOption("1 second"),
          )
        }
      }),
  ).pipe(Effect.flatMap((child) => Effect.promise(() => child.exited)))

const run = (
  command: Command,
): Effect.Effect<number, Error, FileSystem | Scope.Scope> =>
  Effect.gen(function* () {
    if (command.kind === "help") {
      process.stdout.write(USAGE)
      return 0
    }
    if (command.kind === "version") {
      process.stdout.write(`${manifest.version}\n`)
      return 0
    }
    const server = yield* serveScriptedModel(command.options)
    yield* writeRequestsOnExit(server, command.requestsFile)
    if (command.kind === "exec")
      return yield* runChild(command.command, server.baseUrl)
    const environment = Object.entries(harnessEnvironment(server.baseUrl))
      .map(([name, value]) => `  export ${name}=${value}`)
      .join("\n")
    process.stdout.write(
      `flauxde ${manifest.version} is serving ${server.baseUrl}\n${command.options.control === false ? "" : `Control API: ${server.baseUrl}${CONTROL_PATH}\n`}Point a harness here with:\n${environment}\n`,
    )
    return yield* Effect.never
  })

const main = Effect.gen(function* () {
  const command = yield* parseCommand(process.argv.slice(2))
  const code = yield* Effect.scoped(run(command))
  process.exitCode = code
}).pipe(
  Effect.catch((error: Error) =>
    Effect.sync(() => {
      const misused = error instanceof UsageError
      process.stderr.write(
        `flauxde: ${error.message}\n${misused ? "Run flauxde help.\n" : ""}`,
      )
      process.exitCode = misused ? 2 : 1
    }),
  ),
  Effect.provide(BunServices.layer),
)

BunRuntime.runMain(main, { disableErrorReporting: false })
