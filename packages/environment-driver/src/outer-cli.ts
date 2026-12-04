import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import { spawnBunProcess } from "@outer/process-environment/native"
import type { Subprocess } from "bun"
import { Duration, Effect, Option, Path, Schedule } from "effect"
import {
  driverError,
  type DriverLaunch,
  type OuterControl,
} from "#environment-driver/contracts"

const RUN_WITHIN_MS = 30_000
const WAIT_WITHIN_MS = 10_000
const HANG_UP_GRACE = Duration.seconds(5)
const KILLED_WITHIN = Duration.seconds(5)
const OUTPUT_CHARACTERS = 262_144
const SCREEN_CHARACTERS = 65_536
const DEADLINE_SCREEN_CHARACTERS = 2_000
const OUTPUT_AFTER_EXIT_MS = 1_000
const DEFAULT_SIZE = { cols: 100, rows: 30 }
const PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

const NOT_PERSON_COMMANDS = new Set([
  "env",
  "model",
  "inspect",
  "wait",
  "verify",
  "scenario",
  "process",
  "socket",
  "serve",
  "run-gateway",
  "version",
  "install",
  "start",
  "status",
  "stop",
  "kill",
  "logs",
  "release-verify",
  "restore",
  "internal",
  "update",
  "policy",
])

const KEYS = new Map<string, string>([
  ["C-]", "\u001d"],
  ["C-c", "\u0003"],
  ["C-d", "\u0004"],
  ["Enter", "\r"],
  ["Escape", "\u001b"],
  ["Tab", "\t"],
  ["Backspace", "\u007f"],
  ["Up", "\u001b[A"],
  ["Down", "\u001b[B"],
  ["Right", "\u001b[C"],
  ["Left", "\u001b[D"],
])

const refusalOf = (args: ReadonlyArray<string>) => {
  const first = args[0] ?? ""
  if (!/^[a-z][a-z0-9-]*$/u.test(first))
    return "env.outer runs a person's outer command, which starts with a command word such as whoami, spaces or terminal."
  if (NOT_PERSON_COMMANDS.has(first))
    return `env.outer runs only the person's outer commands, so it does not run outer ${first}, which acts on the computer rather than as the person.`
  return undefined
}

type Escape =
  | "text"
  | "escape"
  | "intermediate"
  | "csi"
  | "string"
  | "stringEscape"

const makeScreenText = () => {
  const decoder = new TextDecoder()
  let state: Escape = "text"
  let text = ""
  let dropped = 0
  let closed = false
  const kept: Array<number> = []
  const lineBreak = () => {
    const last = kept.length > 0 ? kept.at(-1) : text.at(-1)?.charCodeAt(0)
    if (last !== undefined && last !== 0x0a) kept.push(0x0a)
  }
  const csi = (final: number) => {
    if ([0x48, 0x66, 0x64, 0x45, 0x46].includes(final)) lineBreak()
    if (final === 0x43) kept.push(0x20)
  }
  const step = (byte: number) => {
    if (state === "text") {
      if (byte === 0x1b) state = "escape"
      else if (
        byte === 0x0a ||
        byte === 0x09 ||
        (byte >= 0x20 && byte !== 0x7f)
      )
        kept.push(byte)
      return
    }
    if (state === "escape") {
      if (byte === 0x5b) state = "csi"
      else if ([0x5d, 0x50, 0x58, 0x5e, 0x5f].includes(byte)) state = "string"
      else if (byte >= 0x20 && byte <= 0x2f) state = "intermediate"
      else {
        if (byte === 0x44 || byte === 0x45) lineBreak()
        state = "text"
      }
      return
    }
    if (state === "intermediate") {
      if (byte < 0x20 || byte > 0x2f) state = "text"
      return
    }
    if (state === "csi") {
      if (byte >= 0x40 && byte <= 0x7e) {
        csi(byte)
        state = "text"
      }
      return
    }
    if (state === "string") {
      if (byte === 0x07) state = "text"
      else if (byte === 0x1b) state = "stringEscape"
      return
    }
    state = byte === 0x5c ? "text" : "string"
  }
  return {
    write: (bytes: Uint8Array) => {
      for (const byte of bytes) step(byte)
      text += decoder.decode(Uint8Array.from(kept.splice(0)), { stream: true })
      if (text.length > SCREEN_CHARACTERS * 2) {
        const cut = text.length - SCREEN_CHARACTERS
        dropped += cut
        text = text.slice(cut)
      }
    },
    close: () => {
      closed = true
    },
    closed: () => closed,
    cursor: () => dropped + text.length,
    since: (after: number) => text.slice(Math.max(0, after - dropped)),
    screen: () => text.slice(-SCREEN_CHARACTERS),
  }
}

type Session = {
  readonly id: string
  readonly pid: number
  readonly terminal: Bun.Terminal
  readonly process: Subprocess
  readonly screen: ReturnType<typeof makeScreenText>
  exitCode: number | null
  signal: string | null
  exited: boolean
  exitedAt: number
}

export const makeOuterCli = (input: {
  readonly root: string
  readonly launch: DriverLaunch
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const sessions = new Map<string, Session>()
    let started = 0

    const environmentOf = (
      clientConfigHome: string,
      profile: string,
      term: string,
    ) =>
      makeExplicitProcessEnvironment({
        purpose: "the person's outer command",
        environment: {
          XDG_CONFIG_HOME: clientConfigHome,
          OUTER_PROFILE: profile,
          HOME: path.join(input.root, "home"),
          TMPDIR: path.join(input.root, "tmp"),
          PATH,
          LANG: "C.UTF-8",
          TERM: term,
        },
      }).pipe(
        Effect.mapError(() =>
          driverError(
            "operation_failed",
            "The outer command's environment could not be made.",
          ),
        ),
      )

    const argv = (args: ReadonlyArray<string>) => [
      input.launch.executable,
      ...input.launch.args,
      ...args,
    ]

    const signalled = (pid: number, signal: NodeJS.Signals) =>
      Effect.try(() => process.kill(pid, signal)).pipe(Effect.ignore)

    const exitedWithin = (
      exited: Effect.Effect<boolean>,
      within: Duration.Input,
    ) =>
      exited.pipe(
        Effect.flatMap((done) => (done ? Effect.void : Effect.fail("running"))),
        Effect.retry(Schedule.spaced(Duration.millis(50))),
        Effect.timeoutOption(within),
        Effect.map(Option.isSome),
        Effect.orElseSucceed(() => false),
      )

    const tail = (text: string) => text.slice(-DEADLINE_SCREEN_CHARACTERS)

    const run = (value: {
      readonly args: ReadonlyArray<string>
      readonly clientConfigHome: string
      readonly profile: string
      readonly timeoutMs: number | undefined
    }) =>
      Effect.gen(function* () {
        const env = yield* environmentOf(
          value.clientConfigHome,
          value.profile,
          "dumb",
        )
        const child = yield* Effect.try({
          try: () =>
            spawnBunProcess({
              cmd: argv(value.args),
              cwd: path.join(input.root, "home"),
              env,
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
            }),
          catch: () =>
            driverError(
              "operation_failed",
              "The outer command could not start.",
            ),
        })
        const within = value.timeoutMs ?? RUN_WITHIN_MS
        const finished = yield* Effect.promise(() =>
          Promise.all([
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
            child.exited,
          ]),
        ).pipe(Effect.timeoutOption(Duration.millis(within)))
        if (Option.isNone(finished)) {
          yield* signalled(child.pid, "SIGKILL")
          return yield* driverError(
            "deadline_exceeded",
            `outer ${value.args.join(" ")} did not exit within ${String(within)} ms, so it was killed.`,
          )
        }
        const [stdout, stderr, exitCode] = finished.value
        return {
          exitCode,
          stdout: stdout.slice(0, OUTPUT_CHARACTERS),
          stderr: stderr.slice(0, OUTPUT_CHARACTERS),
        }
      })

    const answer = (session: Session) => ({
      sessionId: session.id,
      pid: session.pid,
      screen: session.screen.screen(),
      cursor: session.screen.cursor(),
      exited: session.exited,
      exitCode: session.exitCode,
      signal: session.signal,
    })

    const waited = (
      session: Session,
      waitFor: NonNullable<OuterControl["waitFor"]>,
      after: number,
    ) =>
      Effect.gen(function* () {
        const within = waitFor.timeoutMs ?? WAIT_WITHIN_MS
        const from = waitFor.after ?? after
        const holds = Effect.sync(() =>
          session.screen.since(from).includes(waitFor.text)
            ? "held"
            : session.exited &&
                (session.screen.closed() ||
                  Date.now() - session.exitedAt > OUTPUT_AFTER_EXIT_MS)
              ? "exited"
              : "waiting",
        )
        const outcome = yield* holds.pipe(
          Effect.flatMap((state) =>
            state === "waiting" ? Effect.fail(state) : Effect.succeed(state),
          ),
          Effect.retry(Schedule.spaced(Duration.millis(25))),
          Effect.timeoutOption(Duration.millis(within)),
          Effect.orElseSucceed(() => Option.none()),
        )
        const shown = tail(session.screen.screen())
        if (Option.isNone(outcome))
          return yield* driverError(
            "deadline_exceeded",
            `The outer command in session ${session.id} did not show ${JSON.stringify(waitFor.text)} within ${String(within)} ms. Its screen ends: ${JSON.stringify(shown)}`,
          )
        if (outcome.value === "exited")
          return yield* driverError(
            "operation_failed",
            `The outer command in session ${session.id} exited with ${String(session.exitCode ?? session.signal)} before it showed ${JSON.stringify(waitFor.text)}. Its screen ends: ${JSON.stringify(shown)}`,
          )
        return outcome.value
      })

    const start = (value: {
      readonly args: ReadonlyArray<string>
      readonly clientConfigHome: string
      readonly profile: string
      readonly size: { readonly cols: number; readonly rows: number }
    }) =>
      Effect.gen(function* () {
        const env = yield* environmentOf(
          value.clientConfigHome,
          value.profile,
          "xterm-256color",
        )
        const screen = makeScreenText()
        const terminal = yield* Effect.try({
          try: () =>
            new Bun.Terminal({
              cols: value.size.cols,
              rows: value.size.rows,
              data: (_terminal, data) => screen.write(data),
              exit: () => screen.close(),
            }),
          catch: () =>
            driverError(
              "operation_failed",
              "The pseudo-terminal for the outer command could not open.",
            ),
        })
        const child = yield* Effect.try({
          try: () =>
            spawnBunProcess({
              cmd: argv(value.args),
              cwd: path.join(input.root, "home"),
              env,
              terminal,
            }),
          catch: () => {
            terminal.close()
            return driverError(
              "operation_failed",
              "The outer command could not start under its pseudo-terminal.",
            )
          },
        })
        started += 1
        const session: Session = {
          id: `outer-${String(started)}`,
          pid: child.pid,
          terminal,
          process: child,
          screen,
          exitCode: null,
          signal: null,
          exited: false,
          exitedAt: 0,
        }
        yield* Effect.promise(() => child.exited).pipe(
          Effect.andThen(
            Effect.sync(() => {
              session.exitCode = child.exitCode
              session.signal =
                child.signalCode === null ? null : String(child.signalCode)
              session.exitedAt = Date.now()
              session.exited = true
            }),
          ),
          Effect.forkDetach,
        )
        sessions.set(session.id, session)
        return session
      })

    const ended = (session: Session) =>
      Effect.gen(function* () {
        const exited = Effect.sync(() => session.exited)
        if (!session.exited) {
          yield* signalled(session.pid, "SIGHUP")
          if (!(yield* exitedWithin(exited, HANG_UP_GRACE))) {
            yield* signalled(session.pid, "SIGKILL")
            yield* exitedWithin(exited, KILLED_WITHIN)
          }
        }
        yield* Effect.sync(() => {
          if (!session.terminal.closed) session.terminal.close()
        })
        sessions.delete(session.id)
        return answer(session)
      })

    const endAll = Effect.suspend(() =>
      Effect.forEach([...sessions.values()], ended, { discard: true }),
    )

    yield* Effect.addFinalizer(() => endAll)

    const sessionOf = (id: string) => {
      const session = sessions.get(id)
      return session === undefined
        ? Effect.fail(
            driverError(
              "invalid_input",
              `No outer command session ${id} is open; one starts with "session": "start".`,
            ),
          )
        : Effect.succeed(session)
    }

    const stepRefusal = (value: OuterControl) => {
      if (value.session === undefined) {
        if (value.args === undefined)
          return "env.outer needs args, or a session to type into."
        if (
          value.pty !== undefined ||
          value.type !== undefined ||
          value.keys !== undefined ||
          value.waitFor !== undefined ||
          value.end !== undefined
        )
          return 'env.outer takes pty, type, keys, waitFor and end only with a session; "session": "start" runs the command under a pseudo-terminal.'
        return refusalOf(value.args)
      }
      if (value.session === "start") {
        if (value.args === undefined)
          return "env.outer needs args to start a session."
        if (value.end !== undefined || value.timeoutMs !== undefined)
          return "A session's start takes no end or timeoutMs; waitFor takes its own timeoutMs."
        return refusalOf(value.args)
      }
      if (
        value.args !== undefined ||
        value.pty !== undefined ||
        value.timeoutMs !== undefined
      )
        return "A session that is open takes only type, keys, waitFor and end."
      if (value.end !== undefined && value.waitFor !== undefined)
        return "A session's end takes no waitFor."
      return undefined
    }

    return {
      endAll,
      control: (
        value: OuterControl,
        person: {
          readonly clientConfigHome: string
          readonly profile: string
        },
      ) =>
        Effect.gen(function* () {
          const refused = stepRefusal(value)
          if (refused !== undefined)
            return yield* driverError("invalid_input", refused)
          if (value.session === undefined)
            return yield* run({
              args: value.args ?? [],
              ...person,
              timeoutMs: value.timeoutMs,
            })
          const session =
            value.session === "start"
              ? yield* start({
                  args: value.args ?? [],
                  ...person,
                  size: value.pty ?? DEFAULT_SIZE,
                })
              : yield* sessionOf(value.session)
          const typed = `${value.type ?? ""}${(value.keys ?? []).map((key) => KEYS.get(key) ?? "").join("")}`
          const after = typed.length > 0 ? session.screen.cursor() : 0
          if (typed.length > 0) {
            if (session.exited)
              return yield* driverError(
                "invalid_input",
                `The outer command in session ${session.id} has exited, so nothing can be typed into it.`,
              )
            yield* Effect.sync(() => session.terminal.write(typed))
          }
          if (value.end === true) return yield* ended(session)
          if (value.waitFor !== undefined)
            yield* waited(session, value.waitFor, after)
          return answer(session)
        }),
    }
  })
