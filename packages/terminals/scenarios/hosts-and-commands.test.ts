import { describe, it } from "@effect/vitest"
import {
  cleanUp,
  completeScenario,
  expectThat,
  mcpClient,
  scenarioEnvironment,
  startScenario,
  terminalsCommandLine,
  terminals,
} from "#terminals-scenarios/support"
import { BunServices } from "@effect/platform-bun"
import { Effect, FileSystem, Schema } from "effect"

const TITLE_PROMPT = `PROMPT_COMMAND='printf "\\033]0;%s@%s:%s\\007" "$USER" "$HOSTNAME" "$PWD"'\n`

const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`

describe("hosts and commands", () => {
  it.live(
    "a-second-host-is-reached-through-a-command",
    () =>
      Effect.gen(function* () {
        const scenario = yield* startScenario("second-host")
        const other = scenarioEnvironment(scenario.root, "other")
        const pipe = [
          "env",
          "-i",
          ...Object.entries(other).map(([name, value]) => `${name}=${value}`),
          ...terminalsCommandLine(),
          "pipe",
        ]
          .map(quoted)
          .join(" ")
        const agent = yield* mcpClient(scenario, ["--host", `box=${pipe}`])
        yield* scenario.checkpoint(
          "host-offered",
          Effect.gen(function* () {
            const listed = yield* agent.call("terminal_list", {})
            yield* expectThat(
              listed.text.includes("On local:") &&
                listed.text.includes("On box:"),
              `terminal_list showed ${listed.text}`,
            )
          }),
        )
        const remote = yield* scenario.checkpoint(
          "opened-on-the-second-host",
          Effect.gen(function* () {
            const opened = yield* agent.call("terminal_open", {
              host: "box",
              label: "far",
              command: 'sleep 1; echo "home is $HOME"; sleep 600',
            })
            const id = /\bbox:t-[a-z0-9]{6}\b/u.exec(opened.text)?.[0] ?? ""
            yield* expectThat(
              id !== "",
              `terminal_open on box answered ${opened.text}`,
            )
            return id
          }),
        )
        yield* scenario.checkpoint(
          "read-by-its-host-id",
          Effect.gen(function* () {
            const waited = yield* agent.call("terminal_wait", {
              terminal: remote,
              for: "text",
              text: "home is",
              seconds: 10,
            })
            yield* expectThat(
              waited.text.startsWith("The terminal shows"),
              `terminal_wait on ${remote} answered ${waited.text}`,
            )
            const read = yield* agent.call("terminal_read", {
              terminal: remote,
            })
            yield* expectThat(
              read.text.includes(`home is ${scenario.root}/other`),
              `terminal_read ${remote} showed ${read.text}`,
            )
            const local = yield* terminals(scenario, ["ls"])
            yield* expectThat(
              !local.stdout.includes("far"),
              `the local host lists the far terminal: ${local.stdout}`,
            )
          }),
        )
        yield* scenario.checkpoint(
          "closed-by-its-host-id",
          Effect.gen(function* () {
            const closed = yield* agent.call("terminal_close", {
              terminal: remote,
            })
            yield* expectThat(
              !closed.isError,
              `terminal_close answered ${closed.text}`,
            )
          }),
        )
        yield* agent.close()
        yield* completeScenario(scenario)
      }).pipe(Effect.ensuring(cleanUp())),
    30_000,
  )

  it.live(
    "a-person-drives-a-terminal-from-the-command-line",
    () =>
      Effect.gen(function* () {
        const scenario = yield* startScenario("command-line")
        yield* scenario.checkpoint(
          "opened",
          Effect.gen(function* () {
            const opened = yield* terminals(scenario, [
              "open",
              "--label",
              "repl",
            ])
            yield* expectThat(
              opened.code === 0,
              `open answered ${opened.stdout}${opened.stderr}`,
            )
            const waited = yield* terminals(scenario, [
              "wait",
              "repl",
              "--for",
              "prompt",
              "--seconds",
              "10",
            ])
            yield* expectThat(
              waited.code === 0,
              `wait answered ${waited.stdout}${waited.stderr}`,
            )
          }),
        )
        yield* scenario.checkpoint(
          "sent-and-read",
          Effect.gen(function* () {
            const sent = yield* terminals(scenario, [
              "send",
              "repl",
              "sleep 1; echo $((6*7))",
              "--key",
              "Enter",
            ])
            yield* expectThat(
              sent.code === 0,
              `send answered ${sent.stdout}${sent.stderr}`,
            )
            const waited = yield* terminals(scenario, [
              "wait",
              "repl",
              "--for",
              "text",
              "--text",
              "42",
              "--seconds",
              "10",
            ])
            yield* expectThat(
              waited.code === 0,
              `wait answered ${waited.stdout}${waited.stderr}`,
            )
            const read = yield* terminals(scenario, ["read", "repl"])
            yield* expectThat(
              read.stdout.includes("42"),
              `read showed ${read.stdout}`,
            )
          }),
        )
        yield* scenario.checkpoint(
          "listed-and-closed",
          Effect.gen(function* () {
            const listed = yield* terminals(scenario, ["ls"])
            yield* expectThat(
              /^t-[a-z0-9]{6}\trepl\t(idle|running)\t/mu.test(listed.stdout),
              `ls showed ${listed.stdout}`,
            )
            const closed = yield* terminals(scenario, ["close", "repl"])
            yield* expectThat(
              closed.code === 0,
              `close answered ${closed.stdout}${closed.stderr}`,
            )
            const after = yield* terminals(scenario, ["ls"])
            yield* expectThat(
              after.stdout.includes("No terminals are open."),
              `ls after close showed ${after.stdout}`,
            )
          }),
        )
        yield* completeScenario(scenario)
      }).pipe(Effect.ensuring(cleanUp())),
    30_000,
  )
  it.live(
    "a-wait-after-a-send-sees-the-output-when-the-prompt-sets-a-title",
    () =>
      Effect.gen(function* () {
        const scenario = yield* startScenario("title-prompt")
        yield* scenario.checkpoint(
          "opened-with-a-title-prompt",
          Effect.gen(function* () {
            yield* FileSystem.FileSystem.pipe(
              Effect.flatMap((fileSystem) =>
                fileSystem.writeFileString(
                  `${scenario.environment.HOME}/.bashrc`,
                  TITLE_PROMPT,
                ),
              ),
              Effect.provide(BunServices.layer),
            )
            const opened = yield* terminals(scenario, [
              "open",
              "--label",
              "titled",
            ])
            yield* expectThat(
              opened.code === 0,
              `open answered ${opened.stdout}${opened.stderr}`,
            )
            const waited = yield* terminals(scenario, [
              "wait",
              "titled",
              "--for",
              "prompt",
              "--seconds",
              "10",
            ])
            yield* expectThat(
              waited.code === 0,
              `wait answered ${waited.stdout}${waited.stderr}`,
            )
          }),
        )
        yield* scenario.checkpoint(
          "output-seen-after-the-send",
          Effect.gen(function* () {
            for (const round of [1, 2]) {
              const sent = yield* terminals(scenario, [
                "send",
                "titled",
                `sleep 1; echo round-$((${String(round)}*11))`,
                "--key",
                "Enter",
              ])
              yield* expectThat(
                sent.code === 0,
                `send answered ${sent.stdout}${sent.stderr}`,
              )
              const waited = yield* terminals(scenario, [
                "wait",
                "titled",
                "--for",
                "text",
                "--text",
                `round-${String(round * 11)}`,
                "--seconds",
                "10",
              ])
              yield* expectThat(
                waited.code === 0,
                `wait answered ${waited.stdout}${waited.stderr}`,
              )
            }
            const closed = yield* terminals(scenario, ["close", "titled"])
            yield* expectThat(
              closed.code === 0,
              `close answered ${closed.stdout}${closed.stderr}`,
            )
          }),
        )
        yield* completeScenario(scenario)
      }).pipe(Effect.ensuring(cleanUp())),
    40_000,
  )
  it.live(
    "a-project-env-file-stays-out-of-its-terminals",
    () =>
      Effect.gen(function* () {
        const scenario = yield* startScenario("project-env-file")
        yield* scenario.checkpoint(
          "opened-beside-an-env-file",
          Effect.gen(function* () {
            yield* FileSystem.FileSystem.pipe(
              Effect.flatMap((fileSystem) =>
                fileSystem.writeFileString(
                  `${scenario.root}/work/.env`,
                  "TERMINALS_PROBE=from-the-env-file\n",
                ),
              ),
              Effect.provide(BunServices.layer),
            )
            const opened = yield* terminals(scenario, [
              "open",
              "--label",
              "probe",
              "echo probe=${TERMINALS_PROBE:-unset}",
            ])
            yield* expectThat(
              opened.code === 0,
              `open answered ${opened.stdout}${opened.stderr}`,
            )
            const waited = yield* terminals(scenario, [
              "wait",
              "probe",
              "--for",
              "prompt",
              "--seconds",
              "10",
            ])
            yield* expectThat(
              waited.code === 0,
              `wait answered ${waited.stdout}${waited.stderr}`,
            )
          }),
        )
        yield* scenario.checkpoint(
          "the-variable-never-reached-the-shell",
          Effect.gen(function* () {
            const read = yield* terminals(scenario, ["read", "probe"])
            yield* expectThat(
              read.stdout.includes("probe=unset") &&
                !read.stdout.includes("from-the-env-file"),
              `the terminal showed ${read.stdout}`,
            )
            const closed = yield* terminals(scenario, ["close", "probe"])
            yield* expectThat(
              closed.code === 0,
              `close answered ${closed.stdout}${closed.stderr}`,
            )
          }),
        )
        yield* completeScenario(scenario)
      }).pipe(Effect.ensuring(cleanUp())),
    30_000,
  )
  it.live(
    "concurrent-open-keeps-labels-unique-and-close-spares-unrelated-detached-processes",
    () =>
      Effect.gen(function* () {
        const scenario = yield* startScenario("concurrent-open-and-close")
        const bystander = Bun.spawn({
          cmd: ["/bin/sleep", "60"],
          detached: true,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        })
        yield* Effect.gen(function* () {
          yield* scenario.checkpoint(
            "host-warmed",
            Effect.gen(function* () {
              const warm = yield* terminals(scenario, ["ls"])
              yield* expectThat(
                warm.code === 0,
                `ls answered ${warm.stdout}${warm.stderr}`,
              )
            }),
          )
          yield* scenario.checkpoint(
            "only-one-same-label-open-succeeds",
            Effect.gen(function* () {
              const results = yield* Effect.all(
                [
                  terminals(scenario, ["open", "--label", "dup"]),
                  terminals(scenario, ["open", "--label", "dup"]),
                ],
                { concurrency: "unbounded" },
              )
              const succeeded = results.filter((item) => item.code === 0)
              const refused = results.filter((item) => item.code !== 0)
              yield* expectThat(
                succeeded.length === 1 && refused.length === 1,
                `concurrent open returned ${JSON.stringify(results.map((item) => ({ code: item.code, out: item.stdout, err: item.stderr })))}`,
              )
              const listed = yield* terminals(scenario, ["ls", "--json"])
              const decoded = Schema.decodeUnknownOption(
                Schema.fromJsonString(
                  Schema.Array(Schema.Struct({ label: Schema.String })),
                ),
              )(listed.stdout)
              const matching =
                decoded._tag === "Some"
                  ? decoded.value.filter((entry) => entry.label === "dup")
                  : []
              yield* expectThat(
                matching.length === 1,
                `ls --json showed ${listed.stdout}`,
              )
            }),
          )
          yield* scenario.checkpoint(
            "closing-spares-unrelated-detached-process",
            Effect.gen(function* () {
              const closed = yield* terminals(scenario, ["close", "dup"])
              yield* expectThat(
                closed.code === 0,
                `close answered ${closed.stdout}${closed.stderr}`,
              )
              yield* expectThat(
                bystander.exitCode === null,
                `bystander exited with ${String(bystander.exitCode)}`,
              )
            }),
          )
          yield* completeScenario(scenario)
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              bystander.kill("SIGKILL")
            }),
          ),
        )
      }).pipe(Effect.ensuring(cleanUp())),
    30_000,
  )
})
