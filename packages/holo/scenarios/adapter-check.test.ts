import { BunServices } from "@effect/platform-bun"
import { describe, it } from "@effect/vitest"
import {
  completeScenario,
  expectThat,
  holo,
  run,
  startScenario,
  type Scenario,
  stopHosts,
} from "#holo-scenarios/support"
import { Effect, FileSystem } from "effect"

const LYING_ADAPTER = new URL("lying-adapter.ts", import.meta.url).pathname

const gitMeansEveryOperation = Effect.gen(function* () {
  const scenario = yield* startScenario("adapter-check-git")
  yield* scenario.checkpoint(
    "every-check-passes",
    holo(scenario, ["adapter", "check", "git"], { seconds: 60 }).pipe(
      Effect.flatMap((ran) =>
        expectThat(
          ran.code === 0 &&
            !/^failed/mu.test(ran.stdout) &&
            ran.stdout.includes(
              "The git adapter means what holo needs of every operation it has.",
            ),
          `holo adapter check git answered ${String(ran.code)}: ${ran.stdout}${ran.stderr}`,
        ),
      ),
    ),
  )
  yield* completeScenario(scenario)
})

const installLying = (scenario: Scenario) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const installed = `${scenario.root}/home/node_modules/holo-lying`
    yield* fileSystem.makeDirectory(installed, { recursive: true })
    yield* run(scenario, [
      process.execPath,
      "build",
      "--target=bun",
      "--format=esm",
      LYING_ADAPTER,
      "--outfile",
      `${installed}/adapter.js`,
    ])
    yield* fileSystem.writeFileString(
      `${installed}/package.json`,
      JSON.stringify({
        name: "holo-lying",
        type: "module",
        exports: { ".": "./adapter.js" },
      }),
    )
  }).pipe(Effect.provide(BunServices.layer))

const aLyingPublishIsCaught = Effect.gen(function* () {
  const scenario = yield* startScenario("adapter-check-lying")
  yield* scenario.checkpoint(
    "the-adapter-is-bundled-and-installed",
    installLying(scenario),
  )
  yield* scenario.checkpoint(
    "the-lie-is-named",
    holo(scenario, ["adapter", "check", "holo-lying"], {
      cwd: `${scenario.root}/home`,
      seconds: 60,
    }).pipe(
      Effect.flatMap((ran) =>
        expectThat(
          ran.code === 1 &&
            ran.stdout.includes(
              "failed  seal, merge and publish: the merge said it landed, but the person's folder does not hold the branch's src/app.ts.",
            ) &&
            ran.stdout.includes("ok      checkout"),
          `holo adapter check of an adapter whose publish writes nothing answered ${String(ran.code)}: ${ran.stdout}${ran.stderr}`,
        ),
      ),
    ),
  )
  yield* completeScenario(scenario)
})

const anAddedAdapterIsUsed = Effect.gen(function* () {
  const scenario = yield* startScenario("adapter-added")
  const home = `${scenario.root}/home`
  yield* scenario.checkpoint(
    "a-repository-and-an-installed-adapter",
    Effect.gen(function* () {
      yield* installLying(scenario)
      yield* run(scenario, [
        "git",
        "init",
        "--quiet",
        "--initial-branch",
        "main",
      ])
      yield* run(scenario, [
        "git",
        "-c",
        "user.name=person",
        "-c",
        "user.email=person@holo.invalid",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "start",
      ])
    }),
  )
  yield* scenario.checkpoint(
    "the-adapter-is-added",
    holo(scenario, ["adapter", "add", "holo-lying"], { cwd: home }).pipe(
      Effect.flatMap((ran) =>
        expectThat(
          ran.code === 0 && ran.stdout.includes("(lying) from "),
          `holo adapter add holo-lying answered ${String(ran.code)}: ${ran.stdout}${ran.stderr}`,
        ),
      ),
    ),
  )
  yield* scenario.checkpoint(
    "it-is-listed-beside-the-built-in-ones",
    holo(scenario, ["adapter", "ls"]).pipe(
      Effect.flatMap((ran) =>
        expectThat(
          ran.code === 0 &&
            /^lying\s+\/.*adapter\.js$/mu.test(ran.stdout) &&
            /^git\s+built in$/mu.test(ran.stdout),
          `holo adapter ls answered ${String(ran.code)}: ${ran.stdout}${ran.stderr}`,
        ),
      ),
    ),
  )
  yield* scenario.checkpoint(
    "the-repository-is-taken-by-it",
    holo(scenario, ["ls"]).pipe(
      Effect.flatMap((ran) =>
        expectThat(
          ran.code === 0 && ran.stdout.includes("No branches yet"),
          `holo ls with the adapter added answered ${String(ran.code)}: ${ran.stdout}${ran.stderr}`,
        ),
      ),
    ),
  )
  yield* scenario.checkpoint(
    "removed-it-leaves-its-repository-named",
    Effect.gen(function* () {
      const removed = yield* holo(scenario, ["adapter", "remove", "lying"])
      yield* expectThat(
        removed.code === 0 &&
          removed.stdout.includes("no longer uses the lying adapter"),
        `holo adapter remove lying answered ${String(removed.code)}: ${removed.stdout}${removed.stderr}`,
      )
      const listed = yield* holo(scenario, ["ls"])
      yield* expectThat(
        listed.code === 1 &&
          listed.stderr.includes("holo has no adapter for lying repositories"),
        `holo ls after removing the adapter answered ${String(listed.code)}: ${listed.stdout}${listed.stderr}`,
      )
    }),
  )
  yield* completeScenario(scenario)
})

describe("adapter-check", () => {
  it.live("the-git-adapter-means-every-operation", () =>
    gitMeansEveryOperation.pipe(Effect.ensuring(stopHosts())),
  )
  it.live("an-adapter-whose-publish-writes-nothing-is-caught", () =>
    aLyingPublishIsCaught.pipe(Effect.ensuring(stopHosts())),
  )
  it.live("an-added-adapter-is-used-until-removed", () =>
    anAddedAdapterIsUsed.pipe(Effect.ensuring(stopHosts())),
  )
})
