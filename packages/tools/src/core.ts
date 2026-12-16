import { spawnBunProcess } from "@outer/process-environment/native"
import { signalProcessGroup } from "@outer/process-environment/process-group"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
  type ProjectedCommand,
} from "@outer/process-environment/process"
import {
  CELL_EGRESS_BROKER_ENVIRONMENT_NAMES,
  CELL_EGRESS_GIT_CONFIG_ENTRY_NAME,
  makeRuntimeExecutableEnvironmentProjection,
} from "@outer/process-environment"
import {
  Cause,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Schema,
  Scope,
  Stream,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path, layer as posixPathLayer } from "effect/Path"
import type { ChildProcessSpawner } from "effect/process"
import type { Signal } from "effect/process/ChildProcess"

const bunCoreToolPlatformLayer = Layer.unwrap(
  Effect.promise(() => import("@outer/utils/bun-services")).pipe(
    Effect.map((platform) => platform.layer),
  ),
)

function toError(error: unknown): Error {
  return Predicate.isError(error) ? error : new Error(String(error))
}

function runCoreToolEffect<A, E>(
  effect: Effect.Effect<
    A,
    E,
    FileSystem | Path | ChildProcessSpawner.ChildProcessSpawner
  >,
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    effect.pipe(
      Effect.provide(bunCoreToolPlatformLayer),
      Effect.mapError(toError),
    ),
    { signal },
  )
}

export interface CoreToolPlaceExecInput {
  command: string
  cwd?: string
  shell?: string
  tty?: boolean
  login?: boolean
  env?: Record<string, string>
  stdin?: string
  timeoutMs?: number
  yieldTimeMs?: number
  maxOutputTokens?: number
}

export interface CoreToolPlaceWriteStdinInput {
  sessionId: number
  chars?: string
  yieldTimeMs?: number
  maxOutputTokens?: number
}

export interface CoreToolPlaceExecResult {
  stdout: string
  stderr: string
  exitCode: number | null
  sessionId?: number
  running?: boolean
  timedOut?: boolean
}

export interface CoreToolPlaceStatResult {
  type: "file" | "directory" | "symlink" | "other"
  size?: number
  mode?: number
  mtimeMs?: number
}

export interface CoreToolExecutionCancellation {
  readonly signal?: AbortSignal
}

export interface CoreToolPlace {
  exec(
    input: CoreToolPlaceExecInput,
    cancellation?: CoreToolExecutionCancellation,
  ): Promise<CoreToolPlaceExecResult>
  writeStdin(
    input: CoreToolPlaceWriteStdinInput,
    cancellation?: CoreToolExecutionCancellation,
  ): Promise<CoreToolPlaceExecResult>
  readFile(input: { path: string; encoding?: "utf8" }): Promise<string>
  writeFile(input: {
    path: string
    content: string
    encoding?: "utf8"
  }): Promise<void>
  stat(input: { path: string }): Promise<CoreToolPlaceStatResult>
  readdir(input: { path: string }): Promise<string[]>
  mkdir(input: { path: string; recursive?: boolean }): Promise<void>
  rm(input: {
    path: string
    recursive?: boolean
    force?: boolean
  }): Promise<void>
  exists(input: { path: string }): Promise<boolean>
}

export interface ToolExecutionInput {
  cwd: string
  environment?: CoreToolPlace
}

interface LocalExecSession {
  id: number
  proc: {
    readonly pid: number
    readonly writeStdin: (chunk: string) => Promise<void>
    readonly kill: (signal: Signal) => Promise<void>
  }
  stdout: string
  stderr: string
  stdoutOffset: number
  stderrOffset: number
  stdoutTruncated?: boolean
  stderrTruncated?: boolean
  exitCode: number | null
  settled: Promise<void>
  timedOut?: boolean
  timeout?: ReturnType<typeof setTimeout>
  killTimeout?: ReturnType<typeof setTimeout>
}

export interface OwnerLoginShellAccount {
  readonly username: string
  readonly uid: number
  readonly gid: number
  readonly homeDirectory: string
  readonly loginShell: string
  readonly adapter: "zsh" | "bash"
}

export interface OwnerLoginShellEnvironmentOptions {
  readonly resolveAccount?: () => Promise<OwnerLoginShellAccount>
  readonly attemptApiEnvironment?: Readonly<Record<string, string>>
}

const localExecSessions = new Map<number, LocalExecSession>()
let nextLocalExecSessionId = 1

const MAX_SETTIMEOUT_MS = 2_147_483_647
const MAX_SESSION_STREAM_CHARS = 2 * 1024 * 1024

function appendBoundedStream(
  current: string,
  chunk: string,
  truncated: boolean,
) {
  if (truncated || chunk.length === 0) return { text: current, truncated }
  const remaining = MAX_SESSION_STREAM_CHARS - current.length
  if (remaining <= 0) {
    return { text: `${current}\n[output truncated]`, truncated: true }
  }
  if (chunk.length <= remaining) {
    return { text: current + chunk, truncated: false }
  }
  return {
    text: `${current}${chunk.slice(0, remaining)}\n[output truncated]`,
    truncated: true,
  }
}

function defaultYieldTimeMs(value: unknown): number {
  const decoded = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.Number)(value),
  )
  return decoded !== undefined && Number.isFinite(decoded) && decoded >= 0
    ? Math.min(decoded, MAX_SETTIMEOUT_MS)
    : 1_000
}

function truncateOutput(text: string, maxOutputTokens?: number): string {
  if (
    typeof maxOutputTokens !== "number" ||
    !Number.isFinite(maxOutputTokens) ||
    maxOutputTokens <= 0
  ) {
    return text
  }

  const maxChars = Math.max(1, Math.floor(maxOutputTokens * 4))
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n[output truncated]`
}

function takeSessionOutput(
  session: LocalExecSession,
  maxOutputTokens?: number,
): Pick<CoreToolPlaceExecResult, "stdout" | "stderr"> {
  const stdout = session.stdout
  const stderr = session.stderr
  session.stdout = ""
  session.stderr = ""
  session.stdoutOffset = 0
  session.stderrOffset = 0
  session.stdoutTruncated = false
  session.stderrTruncated = false
  return {
    stdout: truncateOutput(stdout, maxOutputTokens),
    stderr: truncateOutput(stderr, maxOutputTokens),
  }
}

async function waitForSession(
  session: LocalExecSession,
  yieldTimeMs: number,
  maxOutputTokens?: number,
): Promise<CoreToolPlaceExecResult> {
  let yielded = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      session.settled,
      new Promise<void>((resolve) => {
        timer = setTimeout(
          () => {
            yielded = true
            resolve()
          },
          Math.min(Math.max(0, yieldTimeMs), MAX_SETTIMEOUT_MS),
        )
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }

  const output = takeSessionOutput(session, maxOutputTokens)
  if (!yielded || session.exitCode !== null) {
    if (session.timeout) clearTimeout(session.timeout)
    localExecSessions.delete(session.id)
    return {
      ...output,
      exitCode: session.exitCode ?? 0,
      running: false,
      ...(session.timedOut === true ? { timedOut: true } : {}),
    }
  }

  return {
    ...output,
    exitCode: null,
    sessionId: session.id,
    running: true,
  }
}

function commandStdin(input: CoreToolPlaceExecInput) {
  return input.stdin === undefined
    ? ({ stream: "pipe", endOnDone: false } as const)
    : Stream.make(new TextEncoder().encode(input.stdin))
}

const OWNER_SHELL_PATH = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

function processToolsShellEnvironment() {
  return {
    OUTER_PROCESS_TOOLS: process.env.OUTER_PROCESS_TOOLS,
    OUTER_USER_ZDOTDIR: process.env.OUTER_USER_ZDOTDIR,
    ZDOTDIR: process.env.ZDOTDIR,
  }
}

function prependPathEntries(
  base: string | undefined,
  leading: ReadonlyArray<string | undefined>,
) {
  const prefixes = leading.filter(
    (entry): entry is string => entry !== undefined && entry.length > 0,
  )
  const existing = (base ?? "")
    .split(":")
    .filter((entry) => entry.length > 0 && !prefixes.includes(entry))
  return [...prefixes, ...existing].join(":")
}

function isolatedShellPath(apiClient: string | undefined) {
  return Effect.gen(function* () {
    const path = yield* Path
    const inherited = process.env.PATH
    const apiFolder =
      apiClient === undefined ? undefined : path.dirname(apiClient)
    return prependPathEntries(inherited, [
      process.env.OUTER_PROCESS_TOOLS,
      apiFolder,
    ])
  }).pipe(Effect.provide(posixPathLayer))
}

function ownerShellPath(apiClient: string | undefined) {
  return Effect.gen(function* () {
    const path = yield* Path
    const apiFolder =
      apiClient === undefined ? undefined : path.dirname(apiClient)
    return prependPathEntries(OWNER_SHELL_PATH, [
      process.env.OUTER_PROCESS_TOOLS,
      apiFolder,
    ])
  }).pipe(Effect.provide(posixPathLayer))
}

async function spawnOwnerLoginCommand(
  input: CoreToolPlaceExecInput,
  resolveAccount: () => Promise<OwnerLoginShellAccount>,
  attemptApiEnvironment: Readonly<Record<string, string>>,
): Promise<LocalExecSession> {
  const id = nextLocalExecSessionId++
  const account = await resolveAccount()
  if (input.shell && input.shell !== account.loginShell) {
    throw new Error(
      `Owner-local execution is bound to ${account.loginShell}; shell override ${input.shell} is not authorized.`,
    )
  }
  if (input.env && Object.keys(input.env).length > 0) {
    throw new Error(
      "Owner-local execution does not accept caller-provided environment values.",
    )
  }
  const cwd = input.cwd || account.homeDirectory
  const bootstrap =
    'set +m 2>/dev/null; builtin cd -- "$1" || exit 125; eval -- "$2"'
  const args =
    account.adapter === "zsh"
      ? ["-l", "-i", "-c", bootstrap, "outer-owner-shell", cwd, input.command]
      : [
          "--login",
          "-i",
          "-c",
          bootstrap,
          "outer-owner-shell",
          cwd,
          input.command,
        ]
  return startLocalExecSession(
    id,
    makeProjectedCommand(account.loginShell, args, {
      cwd: account.homeDirectory,
      detached: process.platform !== "win32",
      stdin: commandStdin(input),
      stdout: "pipe",
      stderr: "pipe",
      environmentProjection: Effect.runSync(
        makeRuntimeExecutableEnvironmentProjection({
          projectionClass: "ambient_login_shell_bootstrap",
          launchDeclaration: {
            OUTER_CLIENT_CONFIG: attemptApiEnvironment.OUTER_CLIENT_CONFIG,
            OUTER_API_CLIENT: attemptApiEnvironment.OUTER_API_CLIENT,
            OUTER_API_PROCESS_CONTEXT:
              attemptApiEnvironment.OUTER_API_PROCESS_CONTEXT,
            ...taskEnvironment(attemptApiEnvironment),
            ...processToolsShellEnvironment(),
            HOME: account.homeDirectory,
            USER: account.username,
            LOGNAME: account.username,
            SHELL: account.loginShell,
            PATH: Effect.runSync(
              ownerShellPath(attemptApiEnvironment.OUTER_API_CLIENT),
            ),
            TMPDIR: "/tmp",
          },
        }),
      ),
    }),
    input,
  )
}

function registerLocalExecSession(input: {
  readonly id: number
  readonly proc: LocalExecSession["proc"]
  readonly exec: CoreToolPlaceExecInput
  readonly run: (session: LocalExecSession) => Promise<number>
  readonly release: () => Promise<void>
}): LocalExecSession {
  const session: LocalExecSession = {
    id: input.id,
    proc: input.proc,
    stdout: "",
    stderr: "",
    stdoutOffset: 0,
    stderrOffset: 0,
    exitCode: null,
    settled: Promise.resolve(),
  }
  session.settled = input
    .run(session)
    .then(
      (exitCode) => {
        session.exitCode = exitCode
      },
      (cause) => {
        session.stderr += cause.message
        session.exitCode = 1
      },
    )
    .finally(() => {
      if (session.timeout) clearTimeout(session.timeout)
      if (session.killTimeout) clearTimeout(session.killTimeout)
      return input.release()
    })

  const timeoutMs = input.exec.timeoutMs
  if (
    typeof timeoutMs === "number" &&
    Number.isFinite(timeoutMs) &&
    timeoutMs > 0
  ) {
    const boundedTimeoutMs = Math.min(timeoutMs, MAX_SETTIMEOUT_MS)
    session.timeout = setTimeout(() => {
      if (session.exitCode === null) {
        session.timedOut = true
        session.stderr += `Command timed out after ${boundedTimeoutMs}ms.\n`
        terminateLocalExecSessionProcessTree(session)
      }
    }, boundedTimeoutMs)
  }

  localExecSessions.set(input.id, session)
  return session
}

function startPipedExecSession(
  id: number,
  command: ProjectedCommand,
  input: CoreToolPlaceExecInput,
) {
  return runCoreToolEffect(
    Effect.gen(function* () {
      const scope = yield* Scope.make("sequential")
      const proc = yield* spawnProjectedCommand(command).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.onError(() => Scope.close(scope, Exit.void)),
      )
      return registerLocalExecSession({
        id,
        exec: input,
        proc: {
          pid: Number(proc.pid),
          writeStdin: (chunk) =>
            runCoreToolEffect(
              Stream.make(new TextEncoder().encode(chunk)).pipe(
                Stream.run(proc.stdin),
              ),
            ),
          kill: (signal) =>
            runCoreToolEffect(proc.kill({ killSignal: signal })),
        },
        run: (session) =>
          runCoreToolEffect(
            Effect.all(
              {
                exitCode: proc.exitCode,
                stdout: Stream.decodeText(proc.stdout).pipe(
                  Stream.runForEach((chunk) =>
                    Effect.sync(() => {
                      const next = appendBoundedStream(
                        session.stdout,
                        chunk,
                        session.stdoutTruncated === true,
                      )
                      session.stdout = next.text
                      session.stdoutTruncated = next.truncated
                    }),
                  ),
                ),
                stderr: Stream.decodeText(proc.stderr).pipe(
                  Stream.runForEach((chunk) =>
                    Effect.sync(() => {
                      const next = appendBoundedStream(
                        session.stderr,
                        chunk,
                        session.stderrTruncated === true,
                      )
                      session.stderr = next.text
                      session.stderrTruncated = next.truncated
                    }),
                  ),
                ),
              },
              { concurrency: "unbounded" },
            ),
          ).then(({ exitCode }) => Number(exitCode)),
        release: () => Effect.runPromise(Scope.close(scope, Exit.void)),
      })
    }),
  )
}

const TERMINAL_COLUMNS = 80
const TERMINAL_ROWS = 24

async function startTerminalExecSession(
  id: number,
  command: ProjectedCommand,
  input: CoreToolPlaceExecInput,
) {
  const decoder = new TextDecoder()
  let receiving: LocalExecSession | undefined
  const proc = spawnBunProcess({
    cmd: [command.command, ...command.args],
    cwd: command.options.cwd,
    env: command.options.environmentProjection,
    terminal: {
      cols: TERMINAL_COLUMNS,
      rows: TERMINAL_ROWS,
      data: (_terminal, data) => {
        if (receiving) {
          const next = appendBoundedStream(
            receiving.stdout,
            decoder.decode(data, { stream: true }),
            receiving.stdoutTruncated === true,
          )
          receiving.stdout = next.text
          receiving.stdoutTruncated = next.truncated
        }
      },
    },
  })
  const terminal = proc.terminal
  if (!terminal) {
    proc.kill("SIGKILL")
    throw new Error("The command could not be given a terminal.")
  }
  if (input.stdin) terminal.write(input.stdin)
  return registerLocalExecSession({
    id,
    exec: input,
    proc: {
      pid: proc.pid,
      writeStdin: async (chunk) => {
        terminal.write(chunk)
      },
      kill: async (signal) => {
        proc.kill(signal)
      },
    },
    run: (session) => {
      receiving = session
      return proc.exited
    },
    release: async () => {
      terminal.close()
    },
  })
}

function startLocalExecSession(
  id: number,
  command: ProjectedCommand,
  input: CoreToolPlaceExecInput,
) {
  return input.tty === true
    ? startTerminalExecSession(id, command, input)
    : startPipedExecSession(id, command, input)
}

const isolatedCellEgressNames: ReadonlySet<string> = new Set(
  CELL_EGRESS_BROKER_ENVIRONMENT_NAMES,
)

function isolatedCellEgressEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        (isolatedCellEgressNames.has(entry[0]) ||
          CELL_EGRESS_GIT_CONFIG_ENTRY_NAME.test(entry[0])),
    ),
  )
}

const TASK_ENVIRONMENT_NAMES = [
  "OUTER_TASK_HTTP_PORT",
  "OUTER_TASK_FOLDER",
  "OUTER_WITH_TASK_FOLDER",
] as const

function taskEnvironment(
  environment: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    TASK_ENVIRONMENT_NAMES.flatMap((name) => {
      const value = environment[name]
      return value === undefined ? [] : [[name, value] as const]
    }),
  )
}

async function spawnIsolatedCommand(
  input: CoreToolPlaceExecInput,
  attemptApiEnvironment: Readonly<Record<string, string>>,
): Promise<LocalExecSession> {
  const shell = input.shell ?? "/bin/sh"
  if (!["/bin/sh", "/bin/bash", "/bin/zsh"].includes(shell)) {
    throw new Error(`Isolated execution does not admit shell ${shell}.`)
  }
  if (input.env && Object.keys(input.env).length > 0) {
    throw new Error(
      "Isolated execution does not accept caller-provided environment values.",
    )
  }
  const environment = {
    ...isolatedCellEgressEnvironment(process.env),
    ...isolatedCellEgressEnvironment(attemptApiEnvironment),
    ...taskEnvironment(attemptApiEnvironment),
    ...processToolsShellEnvironment(),
    OUTER_CLIENT_CONFIG: attemptApiEnvironment.OUTER_CLIENT_CONFIG,
    OUTER_API_CLIENT: attemptApiEnvironment.OUTER_API_CLIENT,
    HOME: attemptApiEnvironment.HOME ?? process.env.HOME,
    PATH: Effect.runSync(
      isolatedShellPath(attemptApiEnvironment.OUTER_API_CLIENT),
    ),
    TMPDIR: attemptApiEnvironment.TMPDIR ?? process.env.TMPDIR,
    TMP: attemptApiEnvironment.TMP ?? process.env.TMP,
    TEMP: attemptApiEnvironment.TEMP ?? process.env.TEMP,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    SHELL: process.env.SHELL,
    TZ: process.env.TZ,
  }
  const session = await startLocalExecSession(
    nextLocalExecSessionId++,
    makeProjectedCommand(
      shell,
      [input.login === true ? "-lc" : "-c", input.command],
      {
        ...(input.cwd ? { cwd: input.cwd } : {}),
        detached: process.platform !== "win32",
        stdin: commandStdin(input),
        stdout: "pipe",
        stderr: "pipe",
        environmentProjection: Effect.runSync(
          makeRuntimeExecutableEnvironmentProjection({
            projectionClass: "isolated_cell",
            launchDeclaration: environment,
          }),
        ),
      },
    ),
    input,
  )
  return session
}

async function signalLocalExecSessionProcess(
  session: LocalExecSession,
  signal: Signal,
): Promise<void> {
  if (
    process.platform !== "win32" &&
    Exit.isSuccess(
      Effect.runSyncExit(signalProcessGroup(session.proc.pid, signal)),
    )
  )
    return
  try {
    await session.proc.kill(signal)
  } catch {}
}

const LOCAL_EXEC_SESSION_KILL_GRACE_MS = 2_000
const LOCAL_EXEC_SESSION_SETTLE_BOUND_MS = 2_000

function terminateLocalExecSessionProcessTree(session: LocalExecSession): void {
  void signalLocalExecSessionProcess(session, "SIGTERM")
  if (session.killTimeout) return
  session.killTimeout = setTimeout(() => {
    void signalLocalExecSessionProcess(session, "SIGKILL")
  }, LOCAL_EXEC_SESSION_KILL_GRACE_MS)
  session.killTimeout.unref?.()
}

function settleLocalExecSessionBounded(
  session: LocalExecSession,
  boundMs: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const bound = setTimeout(resolve, boundMs)
    bound.unref?.()
    void session.settled.finally(() => {
      clearTimeout(bound)
      resolve()
    })
  })
}

function stopLocalExecSession(session: LocalExecSession): void {
  if (session.timeout) {
    clearTimeout(session.timeout)
  }
  localExecSessions.delete(session.id)

  if (session.exitCode !== null) {
    return
  }

  session.stderr +=
    "Command stopped because the execution environment closed.\n"
  terminateLocalExecSessionProcessTree(session)
}

function stopLocalExecSessions(
  sessions: ReadonlyArray<LocalExecSession>,
): Promise<void> {
  for (const session of sessions) {
    stopLocalExecSession(session)
  }
  return Promise.all(
    sessions.map((session) =>
      settleLocalExecSessionBounded(
        session,
        LOCAL_EXEC_SESSION_KILL_GRACE_MS + LOCAL_EXEC_SESSION_SETTLE_BOUND_MS,
      ),
    ),
  ).then(() => undefined)
}

export function disposeLocalCoreToolPlaceSessions(): Promise<void> {
  return stopLocalExecSessions([...localExecSessions.values()])
}

function resolveCurrentOwnerLoginShellAccount(): Promise<OwnerLoginShellAccount> {
  return Promise.resolve().then(() => {
    const loginShell = process.env.SHELL?.trim() ?? ""
    const adapter = loginShell.endsWith("/zsh")
      ? ("zsh" as const)
      : loginShell.endsWith("/bash")
        ? ("bash" as const)
        : null
    if (!adapter || !loginShell.startsWith("/")) {
      throw new Error(
        `Owner-local execution does not support login shell ${loginShell || "<missing>"}.`,
      )
    }
    const uid = process.getuid?.() ?? -1
    const gid = process.getgid?.() ?? -1
    const username = (process.env.USER ?? process.env.LOGNAME ?? "").trim()
    const homeDirectory = (process.env.HOME ?? "").trim()
    if (
      uid < 500 ||
      gid < 0 ||
      homeDirectory === "/" ||
      !homeDirectory.startsWith("/") ||
      !username
    ) {
      throw new Error("Owner-local execution refuses system OS accounts.")
    }
    return {
      username,
      uid,
      gid,
      homeDirectory,
      loginShell,
      adapter,
    }
  })
}

export type LocalCoreToolPlace = CoreToolPlace & {
  readonly dispose: () => Promise<void>
}

export function createOwnerLoginShellCoreToolExecutionEnvironment(
  options: OwnerLoginShellEnvironmentOptions = {},
): LocalCoreToolPlace {
  const resolveAccount =
    options.resolveAccount ?? resolveCurrentOwnerLoginShellAccount
  return createCoreToolPlace((input) =>
    spawnOwnerLoginCommand(
      input,
      resolveAccount,
      options.attemptApiEnvironment ?? {},
    ),
  )
}

function withLocalExecSessionCancellation(input: {
  readonly acquire: () => Promise<LocalExecSession>
  readonly use: (session: LocalExecSession) => Promise<CoreToolPlaceExecResult>
  readonly ended: (session: LocalExecSession) => void
  readonly signal?: AbortSignal
}) {
  return runCoreToolEffect(
    Effect.acquireUseRelease(
      Effect.tryPromise({ try: input.acquire, catch: toError }),
      (session) =>
        Effect.tryPromise({
          try: () =>
            input.use(session).then((result) => {
              if (result.running !== true) input.ended(session)
              return result
            }),
          catch: toError,
        }),
      (session, exit) =>
        Exit.isFailure(exit)
          ? Effect.promise(async () => {
              input.ended(session)
              localExecSessions.delete(session.id)
              if (session.timeout) clearTimeout(session.timeout)
              if (session.exitCode === null)
                await signalLocalExecSessionProcess(session, "SIGKILL")
              await settleLocalExecSessionBounded(
                session,
                LOCAL_EXEC_SESSION_SETTLE_BOUND_MS,
              )
            }).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning(
                      "A failed exec session's process was not stopped cleanly.",
                      { cause },
                    ),
              ),
            )
          : Effect.void,
    ),
    input.signal,
  )
}

function createCoreToolPlace(
  spawnCommand: (input: CoreToolPlaceExecInput) => Promise<LocalExecSession>,
): LocalCoreToolPlace {
  const started = new Set<number>()
  const ended = (session: LocalExecSession) => {
    started.delete(session.id)
  }
  return {
    dispose: () => {
      const sessions = [...started].flatMap((id) => {
        const session = localExecSessions.get(id)
        return session === undefined ? [] : [session]
      })
      started.clear()
      return stopLocalExecSessions(sessions)
    },
    exec: (input, cancellation) =>
      withLocalExecSessionCancellation({
        acquire: () =>
          spawnCommand(input).then((session) => {
            started.add(session.id)
            return session
          }),
        use: (session) =>
          waitForSession(
            session,
            defaultYieldTimeMs(input.yieldTimeMs),
            input.maxOutputTokens,
          ),
        ended,
        signal: cancellation?.signal,
      }),
    writeStdin: (input, cancellation) =>
      withLocalExecSessionCancellation({
        acquire: async () => {
          const session = started.has(input.sessionId)
            ? localExecSessions.get(input.sessionId)
            : undefined
          if (!session)
            throw new Error(`Unknown exec session id: ${input.sessionId}`)
          return session
        },
        use: async (session) => {
          if (typeof input.chars === "string" && input.chars.length > 0)
            await session.proc.writeStdin(input.chars)
          return await waitForSession(
            session,
            defaultYieldTimeMs(input.yieldTimeMs),
            input.maxOutputTokens,
          )
        },
        ended,
        signal: cancellation?.signal,
      }),
    async readFile(input) {
      return await runCoreToolEffect(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          return yield* fileSystem.readFileString(
            input.path,
            input.encoding ?? "utf8",
          )
        }),
      )
    },
    async writeFile(input) {
      await runCoreToolEffect(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          const path = yield* Path
          yield* fileSystem.makeDirectory(path.dirname(input.path), {
            recursive: true,
          })
          yield* fileSystem.writeFileString(input.path, input.content)
        }),
      )
    },
    async stat(input) {
      return await runCoreToolEffect(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          const stat = yield* fileSystem.stat(input.path)
          return {
            type:
              stat.type === "File"
                ? "file"
                : stat.type === "Directory"
                  ? "directory"
                  : stat.type === "SymbolicLink"
                    ? "symlink"
                    : "other",
            size: Number(stat.size),
            mode: stat.mode,
            mtimeMs: Option.isSome(stat.mtime)
              ? stat.mtime.value.getTime()
              : undefined,
          }
        }),
      )
    },
    async readdir(input) {
      return await runCoreToolEffect(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          return yield* fileSystem.readDirectory(input.path)
        }),
      )
    },
    async mkdir(input) {
      await runCoreToolEffect(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          yield* fileSystem.makeDirectory(input.path, {
            recursive: input.recursive,
          })
        }),
      )
    },
    async rm(input) {
      await runCoreToolEffect(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          yield* fileSystem.remove(input.path, {
            recursive: input.recursive === true,
            force: input.force === true,
          })
        }),
      )
    },
    async exists(input) {
      return await runCoreToolEffect(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem
          return yield* fileSystem
            .exists(input.path)
            .pipe(Effect.catch(() => Effect.succeed(false)))
        }),
      )
    },
  }
}

export function createLocalCoreToolPlace(
  attemptApiEnvironment: Readonly<Record<string, string>>,
): LocalCoreToolPlace {
  return process.env.OUTER_EXECUTION_ISOLATION === "own"
    ? createOwnerLoginShellCoreToolExecutionEnvironment({
        attemptApiEnvironment,
      })
    : createCoreToolPlace((input) =>
        spawnIsolatedCommand(input, attemptApiEnvironment),
      )
}
