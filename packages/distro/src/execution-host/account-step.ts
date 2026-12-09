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
import { Config, Duration, Effect, Fiber, Layer, Option, Stream } from "effect"

const SHELL = "/bin/sh"
const OUTPUT_LIMIT = 4096
const STEP_LIMIT = Duration.hours(2)
const TIMED_OUT_EXIT_CODE = 124

type AccountStepRun = {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

const ACCOUNT_NAMES = [
  "HOME",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "USER",
] as const

const accountEnvironment = Effect.forEach(ACCOUNT_NAMES, (name) =>
  Config.String(name).pipe(
    Config.option,
    Effect.map((value) => [name, Option.getOrUndefined(value)] as const),
    Effect.orElseSucceed(() => [name, undefined] as const),
  ),
).pipe(Effect.map((entries) => Object.fromEntries(entries)))

const processLayer = BunChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
)

export const runAccountStep = (file: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const environmentProjection =
        yield* makeRuntimeExecutableEnvironmentProjection({
          projectionClass: "confinement_provider_host",
          managedPlatform: yield* accountEnvironment,
        })
      const child = yield* spawnProjectedCommand(
        makeProjectedCommand(SHELL, [file], {
          environmentProjection,
          stdin: "ignore",
        }),
      )
      const stdout = yield* Stream.mkString(
        Stream.decodeText(child.stdout),
      ).pipe(Effect.forkScoped)
      const stderr = yield* Stream.mkString(
        Stream.decodeText(child.stderr),
      ).pipe(Effect.forkScoped)
      const exitCode = Number(yield* child.exitCode)
      return {
        exitCode,
        stdout: (yield* Fiber.join(stdout)).slice(-OUTPUT_LIMIT),
        stderr: (yield* Fiber.join(stderr)).slice(-OUTPUT_LIMIT),
      } satisfies AccountStepRun
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: STEP_LIMIT,
      orElse: () =>
        Effect.succeed({
          exitCode: TIMED_OUT_EXIT_CODE,
          stdout: "",
          stderr: "The setup step did not finish within two hours.",
        } satisfies AccountStepRun),
    }),
    Effect.provide(processLayer),
    Effect.catch(() =>
      Effect.succeed({
        exitCode: 127,
        stderr: "This computer could not start its setup step.",
        stdout: "",
      } satisfies AccountStepRun),
    ),
  )
