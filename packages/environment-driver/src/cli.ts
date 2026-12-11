import type { EnvironmentDriverExtensions } from "#environment-driver/extensions"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { runApiCli } from "@outer/api-client/cli"
import { runInspectorCli } from "@outer/api-client/inspector"
import {
  Effect,
  FileSystem,
  Layer,
  Path,
  Schema,
  Stream,
  type Types,
} from "effect"
import { runScenarios, ScenarioRunSchema } from "#environment-driver/scenarios"
import { ExploreSpecSchema, runExploration } from "#environment-driver/explore"
import { FetchHttpClient, type HttpClient } from "effect/http"
import type * as Crypto from "@outer/utils/crypto"
import {
  ControlFailureSchema,
  driverError,
  DriverError,
  MaskModeSchema,
  OperationSchemas,
  MAX_FRAME_BYTES,
  StartSchema,
  type DriverLaunch,
} from "#environment-driver/contracts"
import { readInvestigationReport } from "#environment-driver/observations"
import {
  readControlLine,
  spawnDriverChild,
  childClosed,
  terminateChild,
} from "#environment-driver/processes"
import { withoutSecrets } from "#environment-driver/failure-text"
import { serveDriver } from "#environment-driver/server"
import { asJson } from "#environment-driver/json"
import { selectJson } from "#environment-driver/selection"
import {
  HandleSchema,
  invokeDriver,
  parseHandle,
} from "#environment-driver/transport"
import * as NodeCrypto from "@outer/utils/node-crypto"

const START_OUTPUT_CHARACTERS = 4_000
const platform = Layer.mergeAll(
  NodeCrypto.layer,
  BunFileSystem.layer,
  BunPath.layer,
  FetchHttpClient.layer,
)
const ApiGetReachSchema = Schema.Struct({
  address: Schema.optional(Schema.String),
  pin: Schema.optional(Schema.String),
  select: Schema.optional(Schema.String),
})

const print = (value: Schema.Json) =>
  Effect.callback<void, DriverError>((resume) => {
    process.stdout.write(`${JSON.stringify(value)}\n`, (error) => {
      resume(
        error
          ? Effect.fail(
              driverError(
                "output_failed",
                "The command result could not be written.",
              ),
            )
          : Effect.void,
      )
    })
  })

function argument(args: ReadonlyArray<string>, key: string) {
  const index = args.indexOf(key)
  return index === -1 ? undefined : args[index + 1]
}

function validateArguments(args: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const [mode, action] = args
    const offset =
      (mode === "inspect" &&
        (action === undefined || action.startsWith("--"))) ||
      mode === "wait"
        ? 1
        : mode === "api" &&
            ["invoke", "describe", "schema"].includes(action ?? "")
          ? 3
          : 2
    const allowed =
      mode === "api"
        ? ["--input", "--select", "--from", "--timeout-ms", "--correlation-id"]
        : mode === "env" && action === "report"
          ? ["--input", "--read"]
          : mode === "scenario" && action === "run"
            ? ["--input", "--masks"]
            : mode === "scenario" && action === "explore"
              ? [
                  "--input",
                  "--seed",
                  "--runs",
                  "--max-steps",
                  "--masks",
                  "--shrink",
                ]
              : ["--input"]
    allowed.push("--gateway", "--person", "--app")
    const seen = new Set<string>()
    for (let index = offset; index < args.length; index += 2) {
      const name = args[index]
      const value = args[index + 1]
      if (
        name === undefined ||
        !allowed.includes(name) ||
        seen.has(name) ||
        value === undefined ||
        value.startsWith("--")
      )
        return yield* driverError(
          "invalid_input",
          "An option is unknown, duplicated, or missing its value.",
        )
      seen.add(name)
    }
    if (seen.has("--read") && seen.has("--input"))
      return yield* driverError(
        "invalid_input",
        "Offline reports accept --read without --input.",
      )
    return yield* Effect.void
  })
}

const commandInventory = () => ({
  schemaVersion: "outer.environment-driver.commands.v1",
  start: Schema.toJsonSchemaDocument(StartSchema),
  scenario: Schema.toJsonSchemaDocument(ScenarioRunSchema),
  explore: Schema.toJsonSchemaDocument(ExploreSpecSchema),
  operations: Object.fromEntries(
    Object.entries(OperationSchemas).map(([name, schema]) => [
      name,
      Schema.toJsonSchemaDocument(schema),
    ]),
  ),
  usage: [
    "outer env start --input JSON",
    "outer env commands",
    "outer <family> <action> --input JSON",
    "outer inspect --input JSON",
    "outer wait --input JSON",
    "outer api list | describe <operation-id> | invoke <operation-id> --input JSON [--select /pointer] [--from N]",
    'outer api get --input \'{"path":"/gateway/v1/..."}\' [--select /pointer]',
    "outer env report --read /absolute/report.jsonl",
    "outer scenario run --input @/absolute/scenario.json [--masks mask|run]",
    "outer scenario explore --input @/absolute/explore.json [--seed N] [--runs N] [--max-steps N] [--masks mask|run] [--shrink true|false]",
  ],
  selection:
    "Set OUTER_ENV_HANDLE to the private JSON from env start; keep it in memory. Select a Gateway with --gateway <name>; the default is first. env pair starts and pairs one new named Gateway, with a computer pairing code, which the driver makes unless code is given, or, with vouchedBy, a voucher a paired app signs with its own device key. env add-gateway starts one new named Gateway paired with none of the environment's, another person's own Outer, whose first person --gateway <name> acts as. env add-person adds one named person to the Gateway the way its owner adds one; --person <name> acts as that person in api, inspect, socket and wait commands, and the default is first. env pair-app pairs one named app through the SDK's app client with its own device key and a client pairing code, which the driver makes as the first person unless code is given; --app <name> acts as that app in api, socket and wait commands; env unpair-app forgets its credential and device key. env stop closes the entire environment.",
})

const inputJson = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const argumentValue = argument(args, "--input") ?? "{}"
    let text = argumentValue
    if (argumentValue.startsWith("@")) {
      const fs = yield* FileSystem.FileSystem
      const chunks: string[] = []
      let bytes = 0
      yield* fs.stream(argumentValue.slice(1), { chunkSize: 65_536 }).pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) =>
          Effect.gen(function* () {
            bytes += new TextEncoder().encode(chunk).byteLength
            if (bytes > MAX_FRAME_BYTES)
              return yield* driverError(
                "limit_exceeded",
                "The command input exceeds one MiB.",
              )
            chunks.push(chunk)
            return yield* Effect.void
          }),
        ),
      )
      text = chunks.join("")
    }
    if (new TextEncoder().encode(text).byteLength > MAX_FRAME_BYTES)
      return yield* driverError(
        "limit_exceeded",
        "The command input exceeds one MiB.",
      )
    return yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Json),
    )(text)
  })

const decodeControlResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Union([HandleSchema, ControlFailureSchema])),
)

function startDriver(config: typeof StartSchema.Type, launch: DriverLaunch) {
  return Effect.gen(function* () {
    const child = yield* spawnDriverChild(launch, [
      "env",
      "serve",
      "--root",
      config.root,
    ])
    let written = ""
    const note = (chunk: Buffer) => {
      written = `${written}${chunk.toString("utf8")}`.slice(
        -START_OUTPUT_CHARACTERS,
      )
    }
    child.stderr.on("data", note)
    const withOutput = (message: string) =>
      written.trim() === ""
        ? message
        : `${message} Its last output: ${withoutSecrets(written.trim(), [])}`
    const ready = readControlLine(child.stdout).pipe(
      Effect.catch((closed) =>
        childClosed(child).pipe(
          Effect.timeoutOption("1 second"),
          Effect.andThen(
            Effect.fail(driverError(closed.code, withOutput(closed.message))),
          ),
        ),
      ),
    )
    child.stdin.end(`${JSON.stringify(config)}\n`)
    const handle = yield* ready.pipe(
      Effect.timeoutOrElse({
        duration: `${(config.timeoutMs ?? 60_000) + 30_000} millis`,
        orElse: () =>
          Effect.fail(
            driverError(
              "deadline_exceeded",
              withOutput(
                "The environment driver did not answer its start before its deadline.",
              ),
            ),
          ),
      }),
      Effect.flatMap((line) =>
        decodeControlResponse(line).pipe(
          Effect.mapError(() =>
            driverError(
              "operation_failed",
              withOutput(
                "The environment driver answered its start with a line that is not a control response.",
              ),
            ),
          ),
        ),
      ),
      Effect.flatMap((response) =>
        "ok" in response
          ? Effect.fail(
              driverError(response.error.code, response.error.message),
            )
          : Effect.succeed(response),
      ),
      Effect.onError(() => terminateChild(child).pipe(Effect.orDie)),
    )
    child.stdout.destroy()
    child.stderr.destroy()
    child.unref()
    return handle
  })
}

function onboard(
  onboarded: string,
  handle: typeof HandleSchema.Type,
  extensions: EnvironmentDriverExtensions,
) {
  return Effect.gen(function* () {
    if (extensions.onboarding === undefined)
      return yield* driverError(
        "invalid_input",
        "This product does not onboard an account in an isolated environment.",
      )
    const document = yield* extensions
      .onboarding({ onboarded })
      .pipe(Effect.mapError((message) => driverError("invalid_input", message)))
    const specification = yield* Schema.decodeUnknownEffect(ScenarioRunSchema, {
      onExcessProperty: "error",
    })(document).pipe(
      Effect.mapError((issue) =>
        driverError(
          "invalid_input",
          `The onboarding for ${onboarded} is invalid: ${issue.message.slice(0, 600)}`,
        ),
      ),
    )
    const result = yield* runScenarios({
      specification,
      invoke: (command) => invokeDriver(handle, command),
    })
    if (result.status === "failed")
      return yield* driverError(
        "operation_failed",
        `Onboarding ${onboarded} failed: ${result.failed?.message ?? "a step failed"}`,
      )
    return yield* Effect.void
  })
}

function startEnvironment(
  config: typeof StartSchema.Type,
  launch: DriverLaunch,
  extensions: EnvironmentDriverExtensions,
) {
  return Effect.gen(function* () {
    const handle = yield* startDriver(config, launch)
    if (config.onboarded === undefined) return handle
    yield* onboard(config.onboarded, handle, extensions).pipe(
      Effect.onError(() =>
        invokeDriver(handle, { operation: "env.stop", input: {} }).pipe(
          Effect.ignore,
        ),
      ),
    )
    return handle
  })
}

function driverCli(
  args: ReadonlyArray<string>,
  launch: DriverLaunch,
  extensions: EnvironmentDriverExtensions,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const [mode, action] = args
      if (mode === "env" && action === "serve")
        return yield* serveDriver(launch, extensions)
      if (mode === "api" && ["list", "help", "--help"].includes(action ?? ""))
        return yield* runApiCli(args.slice(1))
      if (
        mode === "env" &&
        ["commands", "help", "--help"].includes(action ?? "")
      ) {
        yield* validateArguments(args)
        return yield* print(
          yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
            JSON.stringify(commandInventory()),
          ),
        )
      }
      if (!process.env.OUTER_ENV_HANDLE && mode === "inspect")
        return yield* runInspectorCli(args.slice(1))
      if (!process.env.OUTER_ENV_HANDLE && mode === "api")
        return yield* runApiCli(args.slice(1))
      yield* validateArguments(args)
      if (mode === "scenario") {
        if (action === "explore") {
          const decoded = yield* Schema.decodeUnknownEffect(ExploreSpecSchema, {
            onExcessProperty: "error",
          })(yield* inputJson(args)).pipe(
            Effect.mapError((issue) =>
              driverError(
                "invalid_input",
                `The explore document is invalid: ${issue.message.slice(0, 600)}`,
              ),
            ),
          )
          const seedArg = argument(args, "--seed")
          const runsArg = argument(args, "--runs")
          const maxStepsArg = argument(args, "--max-steps")
          const masksArg = argument(args, "--masks")
          const shrinkArg = argument(args, "--shrink")
          const parseIntegerFlag = (flag: string, raw: string | undefined) => {
            if (raw === undefined) return Effect.succeed(undefined)
            const parsed = Number(raw)
            return Number.isInteger(parsed)
              ? Effect.succeed(parsed)
              : Effect.fail(
                  driverError("invalid_input", `${flag} must be an integer.`),
                )
          }
          const seedOverride = yield* parseIntegerFlag("--seed", seedArg)
          const runsOverride = yield* parseIntegerFlag("--runs", runsArg)
          const maxStepsOverride = yield* parseIntegerFlag(
            "--max-steps",
            maxStepsArg,
          )
          const masksOverride =
            masksArg === undefined
              ? undefined
              : yield* Schema.decodeUnknownEffect(MaskModeSchema)(
                  masksArg,
                ).pipe(
                  Effect.mapError(() =>
                    driverError(
                      "invalid_input",
                      "--masks must be either 'mask' or 'run'.",
                    ),
                  ),
                )
          const shrinkOverride =
            shrinkArg === undefined
              ? undefined
              : shrinkArg === "true"
                ? true
                : shrinkArg === "false"
                  ? false
                  : yield* driverError(
                      "invalid_input",
                      "--shrink must be either 'true' or 'false'.",
                    )
          const merged: Types.Mutable<typeof decoded> = { ...decoded }
          if (seedOverride !== undefined) merged.seed = seedOverride
          if (runsOverride !== undefined) merged.runs = runsOverride
          if (maxStepsOverride !== undefined) merged.maxSteps = maxStepsOverride
          if (masksOverride !== undefined) merged.masks = masksOverride
          if (shrinkOverride !== undefined) merged.shrink = shrinkOverride
          const specification = yield* Schema.decodeUnknownEffect(
            ExploreSpecSchema,
            { onExcessProperty: "error" },
          )(merged).pipe(
            Effect.mapError((issue) =>
              driverError(
                "invalid_input",
                `The explore options are invalid: ${issue.message.slice(0, 600)}`,
              ),
            ),
          )
          const result = yield* runExploration<
            HttpClient.HttpClient | Crypto.Crypto,
            Error | Schema.SchemaError,
            | Crypto.Crypto
            | FileSystem.FileSystem
            | Path.Path
            | HttpClient.HttpClient
          >({
            specification,
            withEnvironment: (_label, envConfig, use) =>
              Effect.scoped(
                Effect.gen(function* () {
                  let handle
                  if (envConfig === undefined) {
                    handle = yield* parseHandle(
                      process.env.OUTER_ENV_HANDLE ?? "",
                    )
                  } else {
                    const fs = yield* FileSystem.FileSystem
                    const path = yield* Path.Path
                    yield* fs
                      .makeDirectory(path.dirname(envConfig.root), {
                        recursive: true,
                      })
                      .pipe(
                        Effect.mapError(() =>
                          driverError(
                            "output_failed",
                            `Could not create explore root directory ${path.dirname(envConfig.root)}.`,
                          ),
                        ),
                      )
                    handle = yield* startEnvironment(
                      envConfig,
                      launch,
                      extensions,
                    )
                  }
                  const owned = envConfig !== undefined
                  if (owned) {
                    yield* Effect.addFinalizer(() =>
                      invokeDriver(handle, {
                        operation: "env.stop",
                        input: {},
                      }).pipe(Effect.asVoid, Effect.orDie),
                    )
                  }
                  return yield* use({
                    invoke: (command) => invokeDriver(handle, command),
                  })
                }),
              ),
          })
          const jsonReport = yield* asJson(result)
          if (specification.report !== undefined) {
            const fs = yield* FileSystem.FileSystem
            yield* fs
              .writeFileString(
                specification.report,
                `${JSON.stringify(jsonReport, null, 2)}\n`,
              )
              .pipe(
                Effect.mapError(() =>
                  driverError(
                    "output_failed",
                    `The explore report could not be written to ${specification.report}.`,
                  ),
                ),
              )
          }
          yield* print(jsonReport)
          if (result.status === "failed") {
            const failedRun = result.runs.find((run) => run.status === "failed")
            return yield* driverError(
              "verification_failed",
              failedRun?.failure?.message ?? "Exploration found a failure.",
            )
          }
          return yield* Effect.void
        }
        if (action !== "run")
          return yield* driverError(
            "invalid_input",
            "Use scenario run or scenario explore with a definition; env commands describes their schemas.",
          )
        const masksArg = argument(args, "--masks")
        const masksOverride =
          masksArg === undefined
            ? undefined
            : yield* Schema.decodeUnknownEffect(MaskModeSchema)(masksArg).pipe(
                Effect.mapError(() =>
                  driverError(
                    "invalid_input",
                    "--masks must be either 'mask' or 'run'.",
                  ),
                ),
              )
        const decodedSpec = yield* Schema.decodeUnknownEffect(
          ScenarioRunSchema,
          { onExcessProperty: "error" },
        )(yield* inputJson(args)).pipe(
          Effect.mapError((issue) =>
            driverError(
              "invalid_input",
              `The scenario document is invalid: ${issue.message.slice(0, 600)}`,
            ),
          ),
        )
        const specification =
          masksOverride === undefined
            ? decodedSpec
            : { ...decodedSpec, masks: masksOverride }
        const handle =
          specification.environment === undefined
            ? yield* parseHandle(process.env.OUTER_ENV_HANDLE ?? "")
            : yield* startEnvironment(
                specification.environment,
                launch,
                extensions,
              )
        const shouldStop =
          specification.stop ?? specification.environment !== undefined
        let stopped = false
        if (shouldStop)
          yield* Effect.addFinalizer(() =>
            stopped
              ? Effect.void
              : invokeDriver(handle, { operation: "env.stop", input: {} }).pipe(
                  Effect.asVoid,
                  Effect.orDie,
                ),
          )
        const result = yield* runScenarios({
          specification,
          invoke: (command) => invokeDriver(handle, command),
        })
        const report = shouldStop
          ? yield* invokeDriver(handle, {
              operation: "env.stop",
              input:
                specification.report === undefined
                  ? {}
                  : { report: specification.report },
            })
          : yield* invokeDriver(handle, {
              operation: "env.report",
              input:
                specification.report === undefined
                  ? {}
                  : { path: specification.report },
            })
        stopped = shouldStop
        yield* print(
          yield* asJson({
            ...result,
            environmentId: handle.environmentId,
            stopped,
            report,
          }),
        )
        if (result.status === "failed")
          return yield* driverError(
            "verification_failed",
            result.failed?.message ?? "The scenario failed.",
          )
        return yield* Effect.void
      }
      if (mode === "env" && action === "start") {
        const config = yield* Schema.decodeUnknownEffect(StartSchema, {
          onExcessProperty: "error",
        })(yield* inputJson(args)).pipe(
          Effect.mapError((issue) =>
            driverError(
              "invalid_input",
              `The start input is invalid: ${withoutSecrets(issue.message, []).slice(0, 600)}`,
            ),
          ),
        )
        return yield* print(yield* startEnvironment(config, launch, extensions))
      }
      const offline = argument(args, "--read")
      if (mode === "env" && action === "report" && offline !== undefined)
        return yield* print(yield* readInvestigationReport(offline))
      if (!process.env.OUTER_ENV_HANDLE) {
        if (mode === "inspect") return yield* runInspectorCli(args.slice(1))
        if (mode === "api") return yield* runApiCli(args.slice(1))
        return yield* driverError(
          "invalid_input",
          "Set OUTER_ENV_HANDLE to the private JSON returned by env start.",
        )
      }
      const handle = yield* parseHandle(process.env.OUTER_ENV_HANDLE)
      let operation: string
      let input = yield* inputJson(args)
      if (mode === "api") {
        operation =
          action === "describe"
            ? "api.describe"
            : action === "schema"
              ? "api.schema"
              : "api.invoke"
        if (action === "describe") input = { operationId: args[2] ?? "" }
        else if (action === "schema") input = { name: args[2] ?? "" }
        else if (action === "get") {
          const timeout = argument(args, "--timeout-ms")
          operation = "api.get"
          const reach =
            yield* Schema.decodeUnknownEffect(ApiGetReachSchema)(input)
          input = yield* asJson({
            path: yield* selectJson(input, "/path"),
            address: reach.address,
            pin: reach.pin,
            select: argument(args, "--select") ?? reach.select,
            timeoutMs: timeout === undefined ? undefined : Number(timeout),
          })
        } else {
          const timeout = argument(args, "--timeout-ms")
          const from = argument(args, "--from")
          input = yield* asJson({
            operationId: action === "invoke" ? (args[2] ?? "") : (action ?? ""),
            input,
            select: argument(args, "--select"),
            from: from === undefined ? undefined : Number(from),
            timeoutMs: timeout === undefined ? undefined : Number(timeout),
            correlationId: argument(args, "--correlation-id"),
          })
        }
      } else if (mode === "inspect" || mode === "wait")
        operation =
          mode === "inspect" && action !== undefined && !action.startsWith("--")
            ? `inspect.${action}`
            : mode
      else operation = `${mode}.${action}`
      const gateway = argument(args, "--gateway")
      const person = argument(args, "--person")
      const app = argument(args, "--app")
      const result = yield* invokeDriver(handle, {
        operation,
        input,
        gateway,
        person,
        app,
      })
      yield* print(result)
      if (
        operation === "verify.effect" &&
        !Schema.is(Schema.Struct({ status: Schema.Literal("passed") }))(result)
      )
        process.exitCode = 2
      return yield* Effect.void
    }),
  ).pipe(Effect.provide(platform))
}

export function runDriverCli(
  args: ReadonlyArray<string>,
  launch: DriverLaunch,
  extensions: EnvironmentDriverExtensions = {},
) {
  return driverCli(args, launch, extensions).pipe(
    Effect.catch((error) => {
      if (args[0] === "env" && args[1] === "serve") return Effect.fail(error)
      const failure =
        error instanceof DriverError
          ? error
          : driverError(
              "invalid_input",
              "The command failed validation or could not read its selected input.",
            )
      return print({
        ok: false,
        error: {
          code: failure.code,
          message: failure.message,
          ...(failure.refusal === undefined
            ? {}
            : { refusal: failure.refusal }),
        },
      }).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode =
              failure.code === "verification_failed"
                ? 2
                : failure.code === "deadline_exceeded"
                  ? 3
                  : 1
          }),
        ),
      )
    }),
  )
}
