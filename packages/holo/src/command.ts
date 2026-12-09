import { Context, Data, Effect } from "effect"

export class CommandFailed extends Data.TaggedError("CommandFailed")<{
  readonly message: string
  readonly command: ReadonlyArray<string>
  readonly exitCode: number
  readonly stderr: string
  readonly stdout: string
}> {}

export type CommandScope = "custody" | "person"

export type Confinement = {
  readonly reads: ReadonlyArray<string>
  readonly writes: ReadonlyArray<string>
}

export type HeldCredential = {
  readonly reference: string
  readonly versionFingerprint: string
}

export type CommandInput = {
  readonly cmd: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly scope: CommandScope
  readonly env: Readonly<Record<string, string>>
  readonly stdin?: Uint8Array | string | undefined
  readonly confine?: Confinement | undefined
  readonly timeoutMs?: number | null | undefined
  readonly maxOutputBytes?: number | undefined
  readonly credentials?: ReadonlyArray<HeldCredential> | undefined
}

export type CommandOutput = {
  readonly exitCode: number
  readonly stdout: Uint8Array
  readonly stderr: string
}

const shown = (cmd: ReadonlyArray<string>) =>
  cmd
    .filter((word) => !word.startsWith("core.") && word !== "-c")
    .slice(0, 6)
    .join(" ")

const SCOPE_ENV = {
  custody: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  person: { GIT_OPTIONAL_LOCKS: "0" },
} satisfies Record<CommandScope, Record<string, string>>

const environmentOf = (input: Pick<CommandInput, "scope" | "env">) => {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env))
    if (value !== undefined && !key.startsWith("GIT_")) env[key] = value
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    ...SCOPE_ENV[input.scope],
    ...input.env,
  }
}

class StoppedEarly extends Error {}

const overCap = (input: CommandInput, stdout: ArrayBuffer, stderr: string) =>
  input.maxOutputBytes !== undefined &&
  stdout.byteLength + stderr.length > input.maxOutputBytes

const bunSpawn = (input: CommandInput) =>
  Effect.tryPromise({
    try: async () => {
      const child = Bun.spawn({
        cmd: [...input.cmd],
        env: environmentOf(input),
        cwd: input.cwd ?? process.cwd(),
        stdin:
          input.stdin === undefined
            ? "ignore"
            : typeof input.stdin === "string"
              ? new TextEncoder().encode(input.stdin)
              : input.stdin,
        stdout: "pipe",
        stderr: "pipe",
      })
      let late = false
      const timer =
        input.timeoutMs === undefined || input.timeoutMs === null
          ? undefined
          : setTimeout(() => {
              late = true
              child.kill()
            }, input.timeoutMs)
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).arrayBuffer(),
        new Response(child.stderr).text(),
        child.exited,
      ]).finally(() => clearTimeout(timer))
      if (overCap(input, stdout, stderr))
        throw new StoppedEarly(
          `it wrote more than ${String(input.maxOutputBytes)} bytes`,
        )
      if (late)
        throw new StoppedEarly(
          `it ran longer than ${String(input.timeoutMs)} ms and was stopped`,
        )
      return {
        exitCode,
        stdout: new Uint8Array(stdout),
        stderr,
      } satisfies CommandOutput
    },
    catch: (cause) =>
      new CommandFailed({
        message:
          cause instanceof StoppedEarly
            ? `${shown(input.cmd)} was stopped: ${cause.message}`
            : `${shown(input.cmd)} could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
        command: input.cmd,
        exitCode: -1,
        stderr: "",
        stdout: "",
      }),
  })

export type BatchProcess = {
  readonly stdin: { readonly write: (text: string) => void }
  readonly stdout: ReadableStream<Uint8Array>
  readonly kill: () => void
}

export type CommandRunnerApi = {
  readonly run: (
    input: CommandInput,
  ) => Effect.Effect<CommandOutput, CommandFailed>
  readonly batch?: (input: {
    readonly cmd: ReadonlyArray<string>
    readonly scope: CommandScope
    readonly env: Readonly<Record<string, string>>
  }) => BatchProcess
}

const bunBatch = (input: {
  readonly cmd: ReadonlyArray<string>
  readonly scope: CommandScope
  readonly env: Readonly<Record<string, string>>
}): BatchProcess => {
  const child = Bun.spawn({
    cmd: [...input.cmd],
    env: environmentOf(input),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  return {
    stdin: {
      write: (text) => {
        void child.stdin.write(text)
        void child.stdin.flush()
      },
    },
    stdout: child.stdout,
    kill: () => child.kill(),
  }
}

export const CommandRunner = Context.Reference<CommandRunnerApi>(
  "@outermachines/holo/CommandRunner",
  { defaultValue: () => ({ run: bunSpawn, batch: bunBatch }) },
)

export const spawnCommand = (input: CommandInput) =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner
    return yield* runner.run(input)
  })

export const runCommand = (input: CommandInput) =>
  spawnCommand(input).pipe(
    Effect.flatMap((output) =>
      output.exitCode === 0
        ? Effect.succeed(output.stdout)
        : Effect.fail(
            new CommandFailed({
              message: `${shown(input.cmd)} failed (${String(output.exitCode)}): ${output.stderr.trim().split("\n").slice(-3).join(" ")}`,
              command: input.cmd,
              exitCode: output.exitCode,
              stderr: output.stderr,
              stdout: new TextDecoder().decode(output.stdout),
            }),
          ),
    ),
  )

export const runText = (input: CommandInput) =>
  runCommand(input).pipe(
    Effect.map((bytes) => new TextDecoder().decode(bytes).replace(/\n$/u, "")),
  )
