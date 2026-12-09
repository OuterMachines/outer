import {
  BunChildProcessSpawner,
  BunFileSystem,
  BunPath,
} from "@effect/platform-bun"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import type { RuntimeExecutableAdministratorCommand } from "@outer/services/runtime-executable"
import { Effect, Fiber, Layer, Option, Redacted, Stream } from "effect"

const SUDO = "/usr/bin/sudo"
const SUDO_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
const STDERR_LIMIT = 4096

type SudoRun = { readonly exitCode: number; readonly stderr: string }

const ROOT_COPY_FOLDER = "/var/lib/outer-administrator"

const ROOT_COPY_SCRIPT = [
  "set -eu",
  "source=$1",
  "expected=$2",
  "shift 2",
  "umask 077",
  `holder=${ROOT_COPY_FOLDER}`,
  'mkdir -p "$holder"',
  'work=$(mktemp -d "$holder/run.XXXXXXXX")',
  `trap 'rm -rf "$work"; rmdir "$holder" 2>/dev/null || true' EXIT`,
  "trap 'exit 129' HUP",
  "trap 'exit 130' INT",
  "trap 'exit 143' TERM",
  'cp -- "$source" "$work/outer"',
  'if command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum < "$work/outer"); else actual=$(shasum -a 256 < "$work/outer"); fi',
  "actual=${actual%% *}",
  'if [ "$actual" != "$expected" ]; then echo "Outer refused to run its setup command as root: $source is not the executable this Outer checked when it started." >&2; exit 1; fi',
  'chmod 0500 "$work/outer"',
  "umask 022",
  '"$work/outer" "$@"',
].join("\n")

export const administratorArguments = (
  command: RuntimeExecutableAdministratorCommand,
) =>
  command.kind === "direct"
    ? {
        argv: [command.command, ...command.args],
        display: ["sudo", command.command, ...command.args],
      }
    : {
        argv: [
          "/bin/sh",
          "-c",
          ROOT_COPY_SCRIPT,
          "outer-administrator",
          command.source,
          command.sha256.slice("sha256:".length),
          ...command.args,
        ],
        display: ["sudo", command.source, ...command.args],
      }

const processLayer = BunChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
)

export const shellQuote = (value: string) =>
  /^[\w@%+=:,./-]+$/u.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`

const SUDO_LINE = /^sudo:\s/u
const FAILURE_TEXT_LIMIT = 1000

const stderrLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

const bounded = (lines: ReadonlyArray<string>) => {
  const whole = lines.join(" ")
  if (whole.length <= FAILURE_TEXT_LIMIT) return whole
  const half = Math.floor((FAILURE_TEXT_LIMIT - 3) / 2)
  const first = lines[0] ?? ""
  const last = lines.at(-1) ?? ""
  return lines.length > 1 &&
    first.length + last.length + 3 <= FAILURE_TEXT_LIMIT
    ? `${first} … ${last}`
    : `${whole.slice(0, half)} … ${whole.slice(-half)}`
}

export const sudoFailure = (
  stderr: string,
  commandLine: (lines: ReadonlyArray<string>) => string | undefined,
) => {
  const lines = stderrLines(stderr)
  const own = lines.filter((line) => SUDO_LINE.test(line))
  const command = commandLine(lines.filter((line) => !SUDO_LINE.test(line)))
  const kept = command === undefined ? own : [...own, command]
  return kept.length === 0 ? undefined : bounded(kept)
}

export const failureLine = (text: string) =>
  sudoFailure(text, (lines) => {
    const meaningful = lines.filter((line) => !line.startsWith("at "))
    const failure = meaningful.find((line) =>
      /error|refused|failed/iu.test(line),
    )
    return (failure ?? meaningful.at(-1))?.replace(/^\[[^\]]+\]\s*/u, "")
  })

export const lastLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .at(-1)

export const sudoRefusedPassword = (stderr: string) =>
  /incorrect password|sorry, try again|authentication failure/iu.test(stderr)

export const sudoNotPermitted = (stderr: string) =>
  /not in the sudoers|may not run sudo|not allowed to execute/iu.test(stderr)

export const sudo = (input: {
  readonly arguments: ReadonlyArray<string>
  readonly password: Option.Option<Redacted.Redacted>
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const environmentProjection =
        yield* makeRuntimeExecutableEnvironmentProjection({
          projectionClass: "confinement_provider_host",
          launchDeclaration: { PATH: SUDO_PATH },
        })
      const child = yield* spawnProjectedCommand(
        makeProjectedCommand(SUDO, input.arguments, {
          environmentProjection,
          stdin: Option.match(input.password, {
            onNone: () => "ignore" as const,
            onSome: (password) =>
              Stream.make(
                new TextEncoder().encode(`${Redacted.value(password)}\n`),
              ),
          }),
          stdout: "ignore",
        }),
      )
      const stderr = yield* Stream.mkString(
        Stream.decodeText(child.stderr),
      ).pipe(Effect.forkScoped)
      const exitCode = Number(yield* child.exitCode)
      const text = yield* Fiber.join(stderr)
      return { exitCode, stderr: text.slice(-STDERR_LIMIT) } satisfies SudoRun
    }),
  ).pipe(
    Effect.provide(processLayer),
    Effect.catch(() =>
      Effect.succeed({
        exitCode: 127,
        stderr: "sudo is not available on this computer.",
      } satisfies SudoRun),
    ),
  )
