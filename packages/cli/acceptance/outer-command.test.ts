import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { describe, expect, it } from "@effect/vitest"
import {
  Config,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  Schema,
  Stream,
} from "effect"
import * as BunServices from "@outer/utils/bun-services"

const SignInSchema = Schema.fromJsonString(
  Schema.Struct({ userId: Schema.String, password: Schema.String }),
)
const HeldListSchema = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ requestId: Schema.String })),
)
const HeldResultSchema = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Array(Schema.Struct({ requestId: Schema.String })),
  }),
)
const EventSchema = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.String,
    taskId: Schema.optional(Schema.String),
    text: Schema.optional(Schema.NullOr(Schema.String)),
  }),
)
const InvokedSchema = Schema.fromJsonString(
  Schema.Struct({ ok: Schema.Literal(true), data: Schema.Json }),
)
const TaskStatusSchema = Schema.Struct({
  task: Schema.Struct({ status: Schema.String }),
})
const TranscriptSchema = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      text: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
})

type Launch = {
  readonly repositoryRoot: string
  readonly releaseRoot: string
  readonly runtimeRoot: string
  readonly home: string
}

const collect = <E, R>(stream: Stream.Stream<Uint8Array, E, R>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (all, chunk) => all + chunk,
    ),
  )

function outer(
  launch: Launch,
  args: ReadonlyArray<string>,
  input: {
    readonly as: "person" | "driver"
    readonly handle?: string
    readonly stdin?: string
  },
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const environment = yield* makeHostProcessEnvironment({
        purpose: "outer_cli_acceptance",
        managedPlatform: {
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          LANG: process.env.LANG,
          USER: process.env.USER,
          LOGNAME: process.env.LOGNAME,
          SHELL: process.env.SHELL,
          HOME: input.as === "person" ? launch.home : process.env.HOME,
        },
        launchDeclaration: {
          OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: launch.releaseRoot,
          OUTER_RUNTIME_ROOT:
            input.as === "person" ? launch.runtimeRoot : undefined,
          OUTER_ENV_HANDLE: input.as === "driver" ? input.handle : undefined,
        },
      })
      const child = yield* spawnProjectedCommand(
        makeProjectedCommand(
          "bun",
          [
            "--conditions=development",
            "products/outer/src/entrypoint.ts",
            ...args,
          ],
          {
            cwd: launch.repositoryRoot,
            environmentProjection: environment,
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
          },
        ),
      )
      yield* Stream.make(input.stdin ?? "").pipe(
        Stream.encodeText,
        Stream.run(child.stdin),
      )
      const [stdout, stderr] = yield* Effect.all(
        [collect(child.stdout), collect(child.stderr)],
        { concurrency: 2 },
      )
      const exitCode = yield* child.exitCode
      return { stdout, stderr, exitCode: Number(exitCode) }
    }),
  )
}

function makeWritable(
  folder: string,
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.chmod(folder, 0o755).pipe(Effect.ignore)
    const entries = yield* fs
      .readDirectory(folder)
      .pipe(Effect.orElseSucceed(() => []))
    for (const entry of entries) {
      const target = path.join(folder, entry)
      const link = yield* fs.readLink(target).pipe(Effect.option)
      if (Option.isSome(link)) continue
      const info = yield* fs.stat(target).pipe(Effect.option)
      if (Option.isSome(info) && info.value.type === "Directory")
        yield* makeWritable(target)
    }
  })
}

function removeWorkFolder(work: string) {
  return makeWritable(work).pipe(
    Effect.andThen(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(work, { recursive: true })
      }),
    ),
    Effect.ignore,
  )
}

function lastLine(text: string) {
  return text.trim().split("\n").at(-1) ?? ""
}

describe("the outer command", () => {
  it.live(
    "a person signs in, runs a message to Main, sees the agent's answer and signs out",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const releaseRoot = yield* Config.String(
          "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
        )
        const repositoryRoot = path.resolve(import.meta.dirname, "../../..")
        const work = yield* fs.makeTempDirectory({
          prefix: "outer-cli-acceptance-",
        })
        yield* Effect.addFinalizer(() => removeWorkFolder(work))
        const launch: Launch = {
          repositoryRoot,
          releaseRoot,
          runtimeRoot: path.join(work, "root"),
          home: path.join(work, "home"),
        }
        yield* fs.makeDirectory(launch.home, { recursive: true })
        const started = yield* outer(
          launch,
          [
            "env",
            "start",
            "--input",
            JSON.stringify({
              root: launch.runtimeRoot,
              output: path.join(work, "recording.jsonl"),
              models: ["claude-haiku-4-5"],
              modelOrigins: ["https://api.anthropic.com"],
              onboarded: "pi",
              webApp: true,
            }),
          ],
          { as: "driver" },
        )
        const handle = lastLine(started.stdout)
        const driver = (args: ReadonlyArray<string>) =>
          outer(launch, args, { as: "driver", handle })
        yield* Effect.addFinalizer(() =>
          driver([
            "env",
            "stop",
            "--input",
            JSON.stringify({ report: path.join(work, "report.json") }),
          ]).pipe(Effect.ignore),
        )
        const signIn = yield* Schema.decodeUnknownEffect(SignInSchema)(
          yield* fs.readFileString(
            path.join(launch.runtimeRoot, "sign-in.json"),
          ),
        )
        const person = (args: ReadonlyArray<string>, stdin?: string) =>
          outer(launch, args, { as: "person", stdin })

        expect((yield* person(["whoami"])).exitCode).toBe(3)
        const login = yield* person(
          ["login", "--user", signIn.userId],
          `${signIn.password}\n`,
        )
        expect(login.exitCode, login.stderr).toBe(0)
        const wrong = yield* person(
          ["login", "--user", signIn.userId, "--profile", "wrong"],
          "not-the-password\n",
        )
        expect(wrong.exitCode, wrong.stderr).toBe(3)
        const whoami = yield* person(["whoami", "--json"])
        expect(whoami.exitCode).toBe(0)
        expect(whoami.stdout).toContain(signIn.userId)

        const running = yield* person([
          "run",
          "--json",
          "outer-cli-acceptance please answer",
        ]).pipe(Effect.forkScoped)
        const heldRequest = Effect.gen(function* () {
          const waited = yield* driver([
            "wait",
            "--input",
            JSON.stringify({
              kind: "model",
              match: { messageIncludes: ["outer-cli-acceptance"] },
              timeoutMs: 45_000,
            }),
          ])
          const text = waited.stdout.trim()
          const list = Option.getOrElse(
            Schema.decodeUnknownOption(HeldListSchema)(text),
            () =>
              Option.match(Schema.decodeUnknownOption(HeldResultSchema)(text), {
                onNone: () => [],
                onSome: (held) => held.result,
              }),
          )
          return list[0]?.requestId ?? ""
        })
        const first = yield* heldRequest
        yield* driver([
          "model",
          "respond",
          "--input",
          JSON.stringify({
            requestId: first,
            actions: [
              {
                tool: "mcp__outer__program_run",
                input: {
                  source:
                    "export default async function main(input) { return tools.tasks.sendMessage(input) }",
                  input: { text: "outer-cli-acceptance-reply" },
                  yield_time_ms: 15_000,
                },
              },
            ],
          }),
        ])
        const second = yield* heldRequest
        yield* driver([
          "model",
          "respond",
          "--input",
          JSON.stringify({ requestId: second, actions: [{ say: "done" }] }),
        ])
        const run = yield* Fiber.join(running).pipe(
          Effect.timeout("90 seconds"),
        )
        expect(run.exitCode).toBe(0)
        const events = run.stdout
          .trim()
          .split("\n")
          .flatMap((line) =>
            Option.toArray(Schema.decodeUnknownOption(EventSchema)(line)),
          )
        const sent = events.find(
          (event) =>
            event.type === "task_created" || event.type === "task_steered",
        )
        expect(sent?.taskId).toBeDefined()
        const taskId = sent?.taskId ?? ""

        const task = yield* driver([
          "api",
          "invoke",
          "task.get",
          "--input",
          JSON.stringify({ path: { taskId } }),
        ])
        const taskData = yield* Schema.decodeUnknownEffect(InvokedSchema)(
          task.stdout.trim(),
        )
        const status = yield* Schema.decodeUnknownEffect(TaskStatusSchema)(
          taskData.data,
        )
        expect(["up_to_date", "settled", "done"]).toContain(status.task.status)
        const transcript = yield* driver([
          "api",
          "invoke",
          "task.transcript",
          "--input",
          JSON.stringify({ path: { taskId } }),
        ])
        const transcriptData = yield* Schema.decodeUnknownEffect(InvokedSchema)(
          transcript.stdout.trim(),
        )
        const items = yield* Schema.decodeUnknownEffect(TranscriptSchema)(
          transcriptData.data,
        )
        expect(
          items.items.some(
            (item) =>
              item.kind === "message" &&
              item.text === "outer-cli-acceptance-reply",
          ),
        ).toBe(true)
        expect(
          events.some(
            (event) =>
              event.type === "message" &&
              event.text === "outer-cli-acceptance-reply",
          ),
        ).toBe(true)

        expect((yield* person(["logout"])).exitCode).toBe(0)
        expect((yield* person(["whoami"])).exitCode).toBe(3)
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    600_000,
  )
})
