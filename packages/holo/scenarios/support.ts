import { appendFileSync, mkdirSync, realpathSync } from "node:fs"
import { Data, Duration, Effect, Schema } from "effect"

export class CheckpointFailed extends Data.TaggedError("CheckpointFailed")<{
  readonly message: string
}> {}

const PACKAGE = realpathSync(new URL("..", import.meta.url).pathname)

const holoCommandLine = (): ReadonlyArray<string> => {
  const built = process.env.HOLO_COMMAND
  return built === undefined || built === ""
    ? [process.execPath, "--no-env-file", `${PACKAGE}/src/cli.ts`]
    : [built]
}

export type ReportFields = Readonly<Record<string, string | number | boolean>>
type ToolArguments = Readonly<Record<string, Schema.Json>>

export type Scenario = {
  readonly name: string
  readonly root: string
  readonly environment: Record<string, string>
  readonly event: (kind: string, fields?: ReportFields) => void
  readonly checkpoint: <A, E>(
    name: string,
    step: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | CheckpointFailed>
}

const started: Array<Record<string, string>> = []

export const startScenario = (name: string) =>
  Effect.sync((): Scenario => {
    const base = process.env.HOLO_SCENARIO_ROOT ?? "/tmp/holo-scenarios"
    const root = `${base}/${name.slice(0, 24)}-${String(Date.now() % 1_000_000)}`
    mkdirSync(`${root}/home`, { recursive: true })
    mkdirSync(`${root}/repo`, { recursive: true })
    mkdirSync(`${root}/tmp`, { recursive: true })
    const report = `${root}/report.jsonl`
    const event = (kind: string, fields: ReportFields = {}) => {
      const line = JSON.stringify({
        at: new Date().toISOString(),
        scenario: name,
        kind,
        ...fields,
      })
      appendFileSync(report, `${line}\n`)
      process.stdout.write(`${line}\n`)
    }
    event("scenario_started", { root })
    const environment = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: `${root}/home`,
      TMPDIR: `${root}/tmp`,
      HOLO_HOME: `${root}/state`,
      HOLO_SOCKET: `${root}/h.sock`,
      JJ_CONFIG: `${root}/home/jj.toml`,
      GIT_CONFIG_NOSYSTEM: "1",
      LANG: "en_US.UTF-8",
    } satisfies Record<string, string>
    started.push(environment)
    return {
      name,
      root,
      environment,
      event,
      checkpoint: (checkpoint, step) =>
        step.pipe(
          Effect.tap(() =>
            Effect.sync(() => event("checkpoint_reached", { checkpoint })),
          ),
          Effect.tapError((error) =>
            Effect.sync(() =>
              event("checkpoint_failed", { checkpoint, error: String(error) }),
            ),
          ),
        ),
    }
  })

export const completeScenario = (scenario: Scenario) =>
  Effect.sync(() => scenario.event("scenario_completed"))

type Ran = {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

const spawnRan = (
  cmd: ReadonlyArray<string>,
  input: {
    readonly cwd: string
    readonly environment: Record<string, string>
    readonly seconds: number
  },
) =>
  Effect.tryPromise({
    try: async (): Promise<Ran> => {
      const child = Bun.spawn({
        cmd: [...cmd],
        cwd: input.cwd,
        env: input.environment,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      })
      const timer = setTimeout(() => child.kill(), input.seconds * 1000)
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      clearTimeout(timer)
      return { code, stdout, stderr }
    },
    catch: (cause) =>
      new CheckpointFailed({ message: `${cmd.join(" ")}: ${String(cause)}` }),
  })

export const holo = (
  scenario: Scenario,
  args: ReadonlyArray<string>,
  input: { readonly cwd?: string; readonly seconds?: number } = {},
) =>
  spawnRan([...holoCommandLine(), ...args], {
    cwd: input.cwd ?? `${scenario.root}/repo`,
    environment: scenario.environment,
    seconds: input.seconds ?? 30,
  }).pipe(
    Effect.tap((ran) =>
      Effect.sync(() =>
        scenario.event("command", {
          command: `holo ${args.join(" ")}`,
          code: ran.code,
          stdout: ran.stdout.slice(0, 2000),
          stderr: ran.stderr.slice(0, 2000),
        }),
      ),
    ),
  )

export const run = (
  scenario: Scenario,
  cmd: ReadonlyArray<string>,
  cwd: string = `${scenario.root}/repo`,
) =>
  spawnRan(cmd, { cwd, environment: scenario.environment, seconds: 30 }).pipe(
    Effect.flatMap((ran) =>
      ran.code === 0
        ? Effect.succeed(ran.stdout)
        : Effect.fail(
            new CheckpointFailed({
              message: `${cmd.join(" ")} exited ${String(ran.code)}: ${ran.stderr}`,
            }),
          ),
    ),
  )

export const expectThat = (holds: boolean, message: string) =>
  holds ? Effect.void : Effect.fail(new CheckpointFailed({ message }))

export const stopHosts = () =>
  Effect.promise(async () => {
    for (const environment of started.splice(0))
      Bun.spawnSync({
        cmd: [...holoCommandLine(), "stop"],
        env: environment,
        stdout: "ignore",
        stderr: "ignore",
      })
  })

const ResultSchema = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
  result: Schema.optional(
    Schema.Struct({
      content: Schema.optional(
        Schema.Array(
          Schema.Struct({ type: Schema.String, text: Schema.String }),
        ),
      ),
      isError: Schema.optional(Schema.Boolean),
      tools: Schema.optional(
        Schema.Array(Schema.Struct({ name: Schema.String })),
      ),
    }),
  ),
})
const decodeResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(ResultSchema),
)

type ToolAnswer = { readonly text: string; readonly isError: boolean }

type McpClient = {
  readonly tools: () => Effect.Effect<ReadonlyArray<string>, CheckpointFailed>
  readonly call: (
    name: string,
    args: ToolArguments,
    seconds?: number,
  ) => Effect.Effect<ToolAnswer, CheckpointFailed>
  readonly close: () => Effect.Effect<void>
}

export const mcpClient = (
  scenario: Scenario,
  cwd: string,
  extra: ReadonlyArray<string> = [],
  environment: Record<string, string> = scenario.environment,
) =>
  Effect.gen(function* () {
    const child = Bun.spawn({
      cmd: [...holoCommandLine(), "mcp", ...extra],
      cwd,
      env: environment,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    })
    const waiting = new Map<number, (line: string) => void>()
    let next = 0
    void (async () => {
      const decoder = new TextDecoder()
      let buffered = ""
      for await (const chunk of child.stdout) {
        buffered += decoder.decode(chunk, { stream: true })
        let at = buffered.indexOf("\n")
        while (at >= 0) {
          const line = buffered.slice(0, at)
          buffered = buffered.slice(at + 1)
          const decoded = decodeResult(line)
          if (decoded._tag === "Some" && typeof decoded.value.id === "number") {
            const found = waiting.get(decoded.value.id)
            waiting.delete(decoded.value.id)
            found?.(line)
          }
          at = buffered.indexOf("\n")
        }
      }
    })()
    const request = (method: string, params: Schema.Json, seconds = 20) =>
      Effect.callback<typeof ResultSchema.Type, CheckpointFailed>((resume) => {
        next += 1
        const id = next
        waiting.set(id, (line) => {
          const decoded = decodeResult(line)
          resume(
            decoded._tag === "Some"
              ? Effect.succeed(decoded.value)
              : Effect.fail(
                  new CheckpointFailed({
                    message: `unreadable answer ${line}`,
                  }),
                ),
          )
        })
        void child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
        )
        void child.stdin.flush()
      }).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(seconds),
          orElse: () =>
            Effect.fail(
              new CheckpointFailed({
                message: `${method} had no answer within ${String(seconds)} s`,
              }),
            ),
        }),
      )
    yield* request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "holo-scenarios", version: "1" },
    })
    void child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    )
    const client: McpClient = {
      tools: () =>
        request("tools/list", {}).pipe(
          Effect.map((answer) =>
            (answer.result?.tools ?? []).map((tool) => tool.name),
          ),
        ),
      call: (name, args, seconds = 20) =>
        request("tools/call", { name, arguments: args }, seconds).pipe(
          Effect.map((answer) => ({
            text: (answer.result?.content ?? [])
              .map((part) => part.text)
              .join("\n"),
            isError: answer.result?.isError === true,
          })),
          Effect.tap((answer) =>
            Effect.sync(() =>
              scenario.event("tool_answer", {
                tool: name,
                isError: answer.isError,
                text: answer.text.slice(0, 2000),
              }),
            ),
          ),
        ),
      close: () =>
        Effect.promise(async () => {
          void child.stdin.end()
          const timer = setTimeout(() => child.kill(), 5000)
          await child.exited
          clearTimeout(timer)
        }),
    }
    return client
  })
