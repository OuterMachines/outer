import type { ChildProcessWithoutNullStreams } from "node:child_process"
import type { Readable } from "node:stream"
import {
  gatewayVolumeSettings,
  makeHostProcessEnvironment,
} from "@outer/process-environment/host"
import { spawn } from "@outer/process-environment/native"
import { type Duration, Effect, Schema } from "effect"
import {
  driverError,
  MAX_FRAME_BYTES,
  type DriverLaunch,
} from "#environment-driver/contracts"
export {
  attachGatewayClockControl,
  makeOffsetClock,
  type OffsetClockController,
} from "#environment-driver/clock"

export const driverEnvironment = (
  declaration: Readonly<Record<string, string | undefined>> = {},
) =>
  makeHostProcessEnvironment({
    purpose: "environment_driver",
    managedPlatform: process.env,
    launchDeclaration: {
      ...gatewayVolumeSettings(process.env),
      OUTER_PRODUCT_DISTRIBUTION_FILE:
        process.env.OUTER_PRODUCT_DISTRIBUTION_FILE,
      OUTER_PRODUCT_DISTRIBUTION_ROOT:
        process.env.OUTER_PRODUCT_DISTRIBUTION_ROOT,
      OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
        process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT,
      ...declaration,
    },
  })

export function readControlLine(stream: Readable) {
  return Effect.callback<string, ReturnType<typeof driverError>>((resume) => {
    let text = ""
    const data = (chunk: Buffer) => {
      text += chunk.toString("utf8")
      if (Buffer.byteLength(text) > MAX_FRAME_BYTES)
        resume(
          Effect.fail(
            driverError("limit_exceeded", "The control frame exceeds one MiB."),
          ),
        )
      const end = text.indexOf("\n")
      if (end !== -1) resume(Effect.succeed(text.slice(0, end)))
    }
    const end = () =>
      resume(
        Effect.fail(
          driverError(
            "operation_failed",
            "The process closed before its control response.",
          ),
        ),
      )
    stream.on("data", data)
    stream.on("end", end)
    stream.on("error", end)
    return Effect.sync(() => {
      stream.off("data", data)
      stream.off("end", end)
      stream.off("error", end)
    })
  })
}

export const parentClosed = Effect.callback<void>((resume) => {
  const end = () => resume(Effect.void)
  process.stdin.on("end", end)
  process.stdin.on("error", end)
  process.stdin.resume()
  return Effect.sync(() => {
    process.stdin.off("end", end)
    process.stdin.off("error", end)
  })
})

export function spawnDriverChild(
  launch: DriverLaunch,
  args: ReadonlyArray<string>,
  declaration: Readonly<Record<string, string | undefined>> = {},
) {
  return driverEnvironment(declaration).pipe(
    Effect.flatMap((env) =>
      Effect.tryPromise({
        try: () =>
          new Promise<ChildProcessWithoutNullStreams>((resolve, reject) => {
            const child = spawn(launch.executable, [...launch.args, ...args], {
              cwd: launch.cwd,
              env,
              detached: true,
              stdio: ["pipe", "pipe", "pipe"],
            })
            child.once("spawn", () => resolve(child))
            child.once("error", reject)
          }),
        catch: () =>
          driverError(
            "operation_failed",
            "Could not spawn the isolated process.",
          ),
      }),
    ),
  )
}

function childExited(child: ChildProcessWithoutNullStreams) {
  return Effect.callback<void>((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(Effect.void)
      return Effect.void
    }
    const closed = () => resume(Effect.void)
    child.on("exit", closed)
    return Effect.sync(() => {
      child.off("exit", closed)
    })
  })
}

export function waitForExit(child: ChildProcessWithoutNullStreams) {
  return childExited(child).pipe(Effect.map(() => child.exitCode))
}

export function childClosed(child: ChildProcessWithoutNullStreams) {
  return Effect.callback<void>((resume) => {
    const closed = () => resume(Effect.void)
    child.on("close", closed)
    return Effect.sync(() => {
      child.off("close", closed)
    })
  })
}

const TERMINATION_GRACE = "10 seconds"
const KILLED_EXIT_WAIT = "30 seconds"

export function terminateChild(
  child: ChildProcessWithoutNullStreams,
  grace: Duration.Input = TERMINATION_GRACE,
) {
  return Effect.gen(function* () {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.stdin.end()
    child.kill("SIGTERM")
    yield* childExited(child).pipe(
      Effect.timeoutOrElse({
        duration: grace,
        orElse: () =>
          Effect.sync(() => child.kill("SIGKILL")).pipe(
            Effect.andThen(childExited(child)),
            Effect.timeout(KILLED_EXIT_WAIT),
            Effect.mapError(() =>
              driverError(
                "operation_failed",
                "The owned process did not confirm exit after termination.",
              ),
            ),
          ),
      }),
    )
  })
}

export const SCRIPTED_TAILNET_DOMAIN = "scripted-tailnet.ts.net"

export const GatewayControlSchema = Schema.Struct({
  scriptedOrigin: Schema.NonEmptyString,
  modelOrigins: Schema.Array(Schema.NonEmptyString),
  modelRequestHeaders: Schema.optional(
    Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString),
  ),
  modelTaskHeader: Schema.optional(Schema.NonEmptyString),
  machineId: Schema.optional(
    Schema.NonEmptyString.check(Schema.isPattern(/^[0-9a-f-]{32,36}$/u)),
  ),
  tailnet: Schema.optional(
    Schema.Struct({
      address: Schema.NonEmptyString,
      gateway: Schema.NonEmptyString,
      token: Schema.NonEmptyString,
      helper: Schema.Struct({
        executable: Schema.NonEmptyString,
        args: Schema.Array(Schema.String),
        cwd: Schema.NonEmptyString,
      }),
    }),
  ),
  sites: Schema.optional(
    Schema.Array(
      Schema.Struct({
        hostname: Schema.NonEmptyString,
        address: Schema.NonEmptyString,
        port: Schema.Int,
      }),
    ),
  ),
  outsideHosts: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  hostedUpdates: Schema.optional(
    Schema.Struct({
      channel: Schema.NonEmptyString,
      releaseServer: Schema.NonEmptyString,
      signingKeys: Schema.Array(Schema.NonEmptyString),
    }),
  ),
  clockControl: Schema.optional(
    Schema.Struct({
      port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
      token: Schema.NonEmptyString,
      initialOffsetMs: Schema.optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      ),
    }),
  ),
})
