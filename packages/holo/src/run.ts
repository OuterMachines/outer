import { callHolo, selfCommand } from "#holo/client"
import { servePlaces } from "#holo/serve"
import { fewNames } from "#holo/tool-text"
import { Effect, FileSystem, Path, Schema } from "effect"

const OpenedSchema = Schema.Struct({
  branchId: Schema.String,
  name: Schema.String,
  made: Schema.Boolean,
  repository: Schema.String,
  dir: Schema.String,
  warmed: Schema.Array(Schema.String),
})

type RunAsked = {
  readonly branch: string
  readonly repo: string
  readonly from: string | null
  readonly version: string | null
  readonly line: string | null
  readonly agent: ReadonlyArray<string>
}

type AgentKind = "claude" | "codex" | "opencode" | "other"

const agentKind = (command: string): AgentKind => {
  const name = command.split("/").at(-1) ?? command
  if (name === "claude") return "claude"
  if (name === "codex") return "codex"
  if (name === "opencode") return "opencode"
  return "other"
}

const PLAIN_WORD = /^[\w@%+=:,./-]+$/u
const shellWord = (word: string) =>
  PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`

const tomlString = (value: string) => JSON.stringify(value)
const tomlArray = (values: ReadonlyArray<string>) =>
  `[${values.map(tomlString).join(", ")}]`

const pinnedWords = (places: {
  readonly root: string
  readonly socket: string
}) => ["--home", places.root, "--socket", places.socket]

const agentArguments = (input: {
  readonly kind: AgentKind
  readonly agent: ReadonlyArray<string>
  readonly branchId: string
  readonly configFolder: string
  readonly pinned: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const [command = "", ...rest] = input.agent
    const mcp = selfCommand([
      ...input.pinned,
      "mcp",
      "--branch-id",
      input.branchId,
    ])
    const turn = selfCommand([
      ...input.pinned,
      "save",
      "--branch-id",
      input.branchId,
      "--turn",
    ])
    const env: Record<string, string> = {}
    if (input.kind === "claude") {
      const mcpFile = path.join(input.configFolder, "claude-mcp.json")
      const settingsFile = path.join(input.configFolder, "claude-settings.json")
      const [mcpCommand = "", ...mcpArgs] = mcp
      yield* fileSystem
        .writeFileString(
          mcpFile,
          JSON.stringify(
            { mcpServers: { holo: { command: mcpCommand, args: mcpArgs } } },
            null,
            2,
          ),
        )
        .pipe(Effect.orDie)
      yield* fileSystem
        .writeFileString(
          settingsFile,
          JSON.stringify(
            {
              hooks: {
                Stop: [
                  {
                    hooks: [
                      {
                        type: "command",
                        command: turn.map(shellWord).join(" "),
                      },
                    ],
                  },
                ],
              },
            },
            null,
            2,
          ),
        )
        .pipe(Effect.orDie)
      return {
        cmd: [
          command,
          "--mcp-config",
          mcpFile,
          "--settings",
          settingsFile,
          ...rest,
        ],
        env,
        turnHook: true,
      }
    }
    if (input.kind === "codex") {
      const [mcpCommand = "", ...mcpArgs] = mcp
      return {
        cmd: [
          command,
          "-c",
          `mcp_servers.holo.command=${tomlString(mcpCommand)}`,
          "-c",
          `mcp_servers.holo.args=${tomlArray(mcpArgs)}`,
          "-c",
          `notify=${tomlArray(turn)}`,
          ...rest,
        ],
        env,
        turnHook: true,
      }
    }
    if (input.kind === "opencode") {
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
        mcp: { holo: { type: "local", command: mcp, enabled: true } },
      })
      return { cmd: [command, ...rest], env, turnHook: false }
    }
    return { cmd: [command, ...rest], env, turnHook: false }
  })

export const runAgent = (asked: RunAsked) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const places = yield* servePlaces
    const opened = Schema.decodeUnknownSync(OpenedSchema)(
      yield* callHolo("open", {
        dir: asked.repo,
        name: asked.branch,
        from: asked.from,
        version: asked.version,
        line: asked.line,
      }),
    )
    const configFolder = path.join(places.runs, opened.branchId)
    yield* fileSystem
      .makeDirectory(configFolder, { recursive: true, mode: 0o700 })
      .pipe(Effect.orDie)
    const kind = agentKind(asked.agent[0] ?? "")
    const prepared = yield* agentArguments({
      kind,
      agent: asked.agent,
      branchId: opened.branchId,
      configFolder,
      pinned: pinnedWords(places),
    })
    process.stderr.write(
      `holo: ${opened.name} ${opened.made ? "starts" : "goes on"} in ${opened.dir}${opened.warmed.length === 0 ? "" : ` (prewarmed: ${fewNames(opened.warmed)})`}; ${opened.repository} does not change until you merge.\n`,
    )
    const environment: Record<string, string> = {}
    for (const [name, value] of Object.entries(process.env))
      if (value !== undefined) environment[name] = value
    const exitCode = yield* Effect.promise(async () => {
      const child = Bun.spawn({
        cmd: [...prepared.cmd],
        cwd: opened.dir,
        env: {
          ...environment,
          ...prepared.env,
          HOLO_BRANCH: opened.name,
          HOLO_BRANCH_ID: opened.branchId,
          HOLO_HOME: places.root,
          HOLO_SOCKET: places.socket,
        },
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      })
      return await child.exited
    })
    const saved = yield* callHolo("save", {
      session: {
        dir: opened.dir,
        branchId: opened.branchId,
        branchName: null,
        autoCreate: false,
      },
      note: null,
      turn: true,
    }).pipe(Effect.orElseSucceed(() => ""))
    process.stderr.write(
      `holo: ${typeof saved === "string" ? saved : ""} Merge it with holo merge ${opened.name} --preview, then holo merge ${opened.name}.${prepared.turnHook ? "" : ` ${kind === "other" ? "This agent" : kind} has no turn hook holo knows, so holo saved a version only when it exited.`}\n`,
    )
    return exitCode
  })
