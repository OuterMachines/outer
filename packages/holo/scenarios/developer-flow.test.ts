import { describe, it } from "@effect/vitest"
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import {
  completeScenario,
  expectThat,
  holo,
  mcpClient,
  run,
  type Scenario,
  startScenario,
  stopHosts,
} from "#holo-scenarios/support"
import { Effect } from "effect"

const read = (path: string) =>
  existsSync(path) ? readFileSync(path, "utf8") : "<missing>"

const personRepository = (
  scenario: Scenario,
  files: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const repo = `${scenario.root}/repo`
    yield* run(scenario, ["git", "init", "-q", "-b", "main", "."])
    yield* run(scenario, ["git", "config", "user.name", "Person"])
    yield* run(scenario, ["git", "config", "user.email", "person@example.com"])
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(`${repo}/${path}`.replace(/\/[^/]+$/u, ""), { recursive: true })
      writeFileSync(`${repo}/${path}`, text)
    }
    yield* run(scenario, ["git", "add", "-A"])
    yield* run(scenario, ["git", "commit", "-q", "-m", "start"])
    return repo
  })

const head = (scenario: Scenario) =>
  run(scenario, ["git", "rev-parse", "HEAD"]).pipe(
    Effect.map((text) => text.trim()),
  )

const checkoutOf = (
  scenario: Scenario,
  branch: string,
  extra: ReadonlyArray<string> = [],
) =>
  holo(scenario, ["checkout", branch, ...extra]).pipe(
    Effect.flatMap((ran) =>
      expectThat(
        ran.code === 0,
        `holo checkout ${branch} exited ${String(ran.code)}: ${ran.stderr}`,
      ).pipe(Effect.as(ran.stdout.trim())),
    ),
  )

const anAgentMergesOnlyItsChangesAndKeepsThePersonsEdit = Effect.gen(
  function* () {
    const scenario = yield* startScenario("agent-merge-keeps-person-edit")
    const repo = yield* personRepository(scenario, {
      "src/login.ts": "export const login = 1\n",
      "README.md": "readme\n",
    })
    writeFileSync(
      `${repo}/README.md`,
      "readme\nthe person's uncommitted line\n",
    )
    const before = yield* head(scenario)
    const agent = yield* mcpClient(scenario, repo, ["--branch", "fix-login"])
    yield* scenario.checkpoint(
      "one-tool",
      Effect.gen(function* () {
        const tools = yield* agent.tools()
        yield* expectThat(
          tools.length === 1 && tools[0] === "files",
          `the MCP server lists ${tools.join(", ")}`,
        )
      }),
    )
    yield* scenario.checkpoint(
      "agent-writes-its-branch-only",
      Effect.gen(function* () {
        const written = yield* agent.call("files", {
          action: "edit",
          path: "src/login.ts",
          old: "login = 1",
          new: "login = 2",
        })
        yield* expectThat(!written.isError, `edit answered ${written.text}`)
        const shown = yield* agent.call("files", {
          action: "read",
          path: "src/login.ts",
        })
        yield* expectThat(
          shown.text.includes("login = 2"),
          `read showed ${shown.text}`,
        )
        const readme = yield* agent.call("files", {
          action: "read",
          path: "README.md",
        })
        yield* expectThat(
          readme.text.includes("the person's uncommitted line"),
          `the agent's read of README.md showed ${readme.text}`,
        )
        yield* expectThat(
          read(`${repo}/src/login.ts`) === "export const login = 1\n",
          `the person's src/login.ts became ${read(`${repo}/src/login.ts`)}`,
        )
      }),
    )
    yield* scenario.checkpoint(
      "preview-lands-nothing",
      Effect.gen(function* () {
        const preview = yield* holo(scenario, [
          "merge",
          "fix-login",
          "--preview",
        ])
        yield* expectThat(
          preview.code === 0 &&
            preview.stdout.includes("src/login.ts") &&
            preview.stdout.includes("+export const login = 2"),
          `the preview answered ${preview.stdout}${preview.stderr}`,
        )
        yield* expectThat(
          (yield* head(scenario)) === before,
          "the preview moved main",
        )
      }),
    )
    yield* scenario.checkpoint(
      "merge-lands-and-keeps-the-edit",
      Effect.gen(function* () {
        const merged = yield* holo(scenario, [
          "merge",
          "fix-login",
          "--message",
          "Fix login",
        ])
        const now = yield* head(scenario)
        yield* expectThat(
          merged.code === 0 && now !== before && merged.stdout.includes(now),
          `holo merge answered ${merged.stdout}${merged.stderr}, and main is at ${now}`,
        )
        const changed = yield* run(scenario, [
          "git",
          "show",
          "--name-only",
          "--format=%s",
          now,
        ])
        yield* expectThat(
          changed.trim() === "Fix login\n\nsrc/login.ts",
          `the commit holds ${changed}`,
        )
        yield* expectThat(
          read(`${repo}/src/login.ts`) === "export const login = 2\n" &&
            read(`${repo}/README.md`) ===
              "readme\nthe person's uncommitted line\n",
          `the folder holds ${read(`${repo}/src/login.ts`)} and ${read(`${repo}/README.md`)}`,
        )
        const status = yield* run(scenario, ["git", "status", "--porcelain"])
        yield* expectThat(
          status.trim() === "M README.md",
          `git status shows ${status}`,
        )
      }),
    )
    yield* agent.close()
    yield* completeScenario(scenario)
  },
)

const aClashingMergeNamesThePathsAndLandsNothing = Effect.gen(function* () {
  const scenario = yield* startScenario("clash-names-paths")
  const repo = yield* personRepository(scenario, { "list.txt": "a\nb\nc\n" })
  const first = yield* checkoutOf(scenario, "fix-login")
  const second = yield* checkoutOf(scenario, "add-search")
  writeFileSync(`${first}/list.txt`, "a\nb-login\nc\n")
  writeFileSync(`${second}/list.txt`, "a\nb-search\nc\n")
  writeFileSync(`${second}/search.ts`, "search\n")
  yield* scenario.checkpoint(
    "first-lands",
    holo(scenario, ["merge", "fix-login"]).pipe(
      Effect.flatMap((ran) =>
        expectThat(
          ran.code === 0,
          `the first merge answered ${ran.stdout}${ran.stderr}`,
        ),
      ),
    ),
  )
  const landed = yield* head(scenario)
  yield* scenario.checkpoint(
    "second-names-the-clash",
    Effect.gen(function* () {
      const ran = yield* holo(scenario, ["merge", "add-search"])
      yield* expectThat(
        ran.code === 2 &&
          ran.stdout.includes("Nothing landed") &&
          ran.stdout.includes("list.txt"),
        `the clashing merge exited ${String(ran.code)}: ${ran.stdout}${ran.stderr}`,
      )
      yield* expectThat(
        (yield* head(scenario)) === landed,
        "the clashing merge moved main",
      )
      yield* expectThat(
        !existsSync(`${repo}/search.ts`),
        "search.ts reached the folder",
      )
    }),
  )
  yield* scenario.checkpoint(
    "resolved-merge-lands",
    Effect.gen(function* () {
      const ran = yield* holo(scenario, [
        "merge",
        "add-search",
        "--resolve",
        "list.txt=folder",
      ])
      yield* expectThat(
        ran.code === 0,
        `the resolved merge answered ${ran.stdout}${ran.stderr}`,
      )
      yield* expectThat(
        read(`${repo}/list.txt`) === "a\nb-login\nc\n" &&
          read(`${repo}/search.ts`) === "search\n",
        `the folder holds ${read(`${repo}/list.txt`)} and ${read(`${repo}/search.ts`)}`,
      )
    }),
  )
  yield* completeScenario(scenario)
})

const aThirdAgentBuildsOnABranchAndMergesBackIntoIt = Effect.gen(function* () {
  const scenario = yield* startScenario("stacked-branch-merges-back")
  const repo = yield* personRepository(scenario, { "search.ts": "search v1\n" })
  const search = yield* checkoutOf(scenario, "add-search")
  writeFileSync(`${search}/search.ts`, "search v2\n")
  const ui = yield* checkoutOf(scenario, "search-ui", ["--from", "add-search"])
  yield* scenario.checkpoint(
    "starts-from-unmerged-work",
    expectThat(
      read(`${ui}/search.ts`) === "search v2\n",
      `search-ui starts with ${read(`${ui}/search.ts`)}`,
    ),
  )
  writeFileSync(`${ui}/ui.ts`, "ui\n")
  yield* scenario.checkpoint(
    "merges-back-into-its-branch",
    Effect.gen(function* () {
      const before = yield* head(scenario)
      const ran = yield* holo(scenario, ["merge", "search-ui"])
      yield* expectThat(
        ran.code === 0 && ran.stdout.includes("add-search"),
        `holo merge search-ui answered ${ran.stdout}${ran.stderr}`,
      )
      yield* expectThat(
        read(`${search}/ui.ts`) === "ui\n",
        `add-search's checkout holds ${read(`${search}/ui.ts`)}`,
      )
      yield* expectThat(
        (yield* head(scenario)) === before && !existsSync(`${repo}/ui.ts`),
        "the person's folder changed",
      )
    }),
  )
  yield* scenario.checkpoint(
    "lands-together",
    Effect.gen(function* () {
      const ran = yield* holo(scenario, ["merge", "add-search"])
      yield* expectThat(
        ran.code === 0,
        `holo merge add-search answered ${ran.stdout}${ran.stderr}`,
      )
      yield* expectThat(
        read(`${repo}/search.ts`) === "search v2\n" &&
          read(`${repo}/ui.ts`) === "ui\n",
        `the folder holds ${read(`${repo}/search.ts`)} and ${read(`${repo}/ui.ts`)}`,
      )
    }),
  )
  yield* completeScenario(scenario)
})

const restoreUndoesATurnAndCanItselfBeUndone = Effect.gen(function* () {
  const scenario = yield* startScenario("restore-undoes-a-turn")
  yield* personRepository(scenario, { "app.ts": "v1\n" })
  const dir = yield* checkoutOf(scenario, "add-search")
  writeFileSync(`${dir}/app.ts`, "v2\n")
  const saveTurn = holo(scenario, ["save", "add-search", "--turn"], {
    cwd: dir,
  })
  yield* saveTurn
  writeFileSync(`${dir}/app.ts`, "v3 broken\n")
  writeFileSync(`${dir}/junk.ts`, "junk\n")
  yield* saveTurn
  yield* scenario.checkpoint(
    "two-turns-two-versions",
    holo(scenario, ["versions", "add-search"]).pipe(
      Effect.flatMap((ran) =>
        expectThat(
          ran.stdout.includes("v1  turn") && ran.stdout.includes("v2  turn"),
          `holo versions showed ${ran.stdout}${ran.stderr}`,
        ),
      ),
    ),
  )
  yield* scenario.checkpoint(
    "restore-takes-the-turn-back",
    Effect.gen(function* () {
      const ran = yield* holo(scenario, ["restore", "add-search", "v1"])
      yield* expectThat(
        ran.code === 0,
        `holo restore answered ${ran.stdout}${ran.stderr}`,
      )
      yield* expectThat(
        read(`${dir}/app.ts`) === "v2\n" && !existsSync(`${dir}/junk.ts`),
        `the checkout holds ${read(`${dir}/app.ts`)} and junk.ts ${String(existsSync(`${dir}/junk.ts`))}`,
      )
    }),
  )
  yield* scenario.checkpoint(
    "the-restore-is-undone",
    Effect.gen(function* () {
      const ran = yield* holo(scenario, ["restore", "add-search", "v2"])
      yield* expectThat(
        ran.code === 0,
        `holo restore v2 answered ${ran.stdout}${ran.stderr}`,
      )
      yield* expectThat(
        read(`${dir}/app.ts`) === "v3 broken\n" &&
          read(`${dir}/junk.ts`) === "junk\n",
        `the checkout holds ${read(`${dir}/app.ts`)}`,
      )
    }),
  )
  yield* completeScenario(scenario)
})

const aNewCheckoutStartsWarm = Effect.gen(function* () {
  const scenario = yield* startScenario("checkout-starts-warm")
  yield* personRepository(scenario, {
    ".gitignore": "node_modules/\n",
    ".holo/prewarm.sh":
      "mkdir -p node_modules/dep && echo installed > node_modules/dep/index.js\n",
    "app.ts": "app\n",
  })
  yield* scenario.checkpoint(
    "prewarm-runs-once",
    holo(scenario, ["prewarm"], { seconds: 120 }).pipe(
      Effect.flatMap((ran) =>
        expectThat(
          ran.code === 0 && ran.stdout.includes("node_modules"),
          `holo prewarm answered ${ran.stdout}${ran.stderr}`,
        ),
      ),
    ),
  )
  yield* scenario.checkpoint(
    "checkout-has-the-outputs",
    Effect.gen(function* () {
      const dir = yield* checkoutOf(scenario, "warm")
      yield* expectThat(
        read(`${dir}/node_modules/dep/index.js`) === "installed\n",
        `the checkout's node_modules/dep/index.js holds ${read(`${dir}/node_modules/dep/index.js`)}`,
      )
      const ls = yield* holo(scenario, ["ls"])
      yield* expectThat(
        ls.stdout.includes("warm") && ls.stdout.includes("0 changed"),
        `holo ls showed ${ls.stdout}`,
      )
    }),
  )
  yield* completeScenario(scenario)
})

const holoRunStartsAnAgentInItsOwnCheckout = Effect.gen(function* () {
  const scenario = yield* startScenario("run-starts-agent")
  const repo = yield* personRepository(scenario, { "app.ts": "app\n" })
  yield* scenario.checkpoint(
    "agent-runs-in-its-checkout",
    Effect.gen(function* () {
      const ran = yield* holo(scenario, [
        "run",
        "tidy",
        "--",
        "/bin/sh",
        "-c",
        'printf "tidy\\n" > app.ts && printf "%s" "$HOLO_BRANCH" > branch.txt',
      ])
      yield* expectThat(
        ran.code === 0,
        `holo run answered ${ran.stdout}${ran.stderr}`,
      )
      yield* expectThat(
        read(`${repo}/app.ts`) === "app\n",
        `the person's app.ts became ${read(`${repo}/app.ts`)}`,
      )
      const versions = yield* holo(scenario, ["versions", "tidy"])
      yield* expectThat(
        versions.stdout.includes("v1  turn") &&
          versions.stdout.includes("2 files"),
        `holo versions showed ${versions.stdout}`,
      )
    }),
  )
  yield* completeScenario(scenario)
})

const theHostIsPrivate = Effect.gen(function* () {
  const scenario = yield* startScenario("host-is-private")
  yield* personRepository(scenario, { "app.ts": "app\n" })
  yield* holo(scenario, ["ls"])
  yield* scenario.checkpoint(
    "socket-only-the-person-opens",
    Effect.gen(function* () {
      const socket = scenario.environment.HOLO_SOCKET ?? ""
      const mode = statSync(socket).mode & 0o777
      yield* expectThat(
        mode === 0o600,
        `the socket's mode is ${mode.toString(8)}`,
      )
      const state = statSync(scenario.environment.HOLO_HOME ?? "").mode & 0o777
      yield* expectThat(
        state === 0o700,
        `holo's state folder's mode is ${state.toString(8)}`,
      )
    }),
  )
  yield* scenario.checkpoint(
    "stop-leaves",
    holo(scenario, ["stop"]).pipe(
      Effect.flatMap(() => Effect.sleep(500)),
      Effect.flatMap(() =>
        expectThat(
          !existsSync(scenario.environment.HOLO_SOCKET ?? ""),
          "the socket stayed after holo stop",
        ),
      ),
    ),
  )
  yield* completeScenario(scenario)
})

const aJujutsuMergeLandsUnderTheWorkingCopy = Effect.gen(function* () {
  const scenario = yield* startScenario("jujutsu-merge")
  const repo = `${scenario.root}/repo`
  writeFileSync(
    scenario.environment.JJ_CONFIG ?? "",
    '[user]\nname = "Person"\nemail = "person@example.com"\n',
  )
  yield* run(scenario, ["jj", "git", "init", "--colocate", "."])
  writeFileSync(`${repo}/f.txt`, "one\n")
  yield* run(scenario, ["jj", "describe", "-m", "start"])
  yield* run(scenario, ["jj", "new"])
  yield* run(scenario, ["jj", "bookmark", "set", "main", "-r", "@-"])
  writeFileSync(`${repo}/wip.txt`, "person wip\n")
  const dir = yield* checkoutOf(scenario, "more")
  writeFileSync(`${dir}/f.txt`, "one\ntwo\n")
  yield* scenario.checkpoint(
    "lands-under-the-working-copy",
    Effect.gen(function* () {
      const ran = yield* holo(scenario, [
        "merge",
        "more",
        "--message",
        "add two",
      ])
      yield* expectThat(
        ran.code === 0,
        `holo merge answered ${ran.stdout}${ran.stderr}`,
      )
      const parent = yield* run(scenario, [
        "jj",
        "log",
        "--no-graph",
        "-r",
        "@-",
        "-T",
        "description.first_line()",
      ])
      yield* expectThat(parent.trim() === "add two", `@- is ${parent}`)
      yield* expectThat(
        read(`${repo}/f.txt`) === "one\ntwo\n" &&
          read(`${repo}/wip.txt`) === "person wip\n",
        `the folder holds ${read(`${repo}/f.txt`)} and ${read(`${repo}/wip.txt`)}`,
      )
      const main = yield* run(scenario, [
        "jj",
        "log",
        "--no-graph",
        "-r",
        "main",
        "-T",
        "description.first_line()",
      ])
      yield* expectThat(
        main.trim() === "start",
        `the main bookmark moved to ${main}`,
      )
    }),
  )
  yield* completeScenario(scenario)
})

const removingACheckedOutFileReadsMissing = Effect.gen(function* () {
  const scenario = yield* startScenario("checked-out-remove-reads-missing")
  const repo = yield* personRepository(scenario, {
    "a.txt": "alpha\n",
    "sub/c.txt": "charlie\n",
    "other/d.txt": "delta\n",
  })
  const agent = yield* mcpClient(scenario, repo, ["--branch", "rm-check"])
  yield* scenario.checkpoint(
    "sparse-checkout-and-remove",
    Effect.gen(function* () {
      const checkedOut = yield* agent.call("files", {
        action: "checkout",
        folders: ["sub"],
      })
      yield* expectThat(
        !checkedOut.isError,
        `checkout answered ${checkedOut.text}`,
      )
      const removed = yield* agent.call("files", {
        action: "remove",
        path: "a.txt",
      })
      yield* expectThat(!removed.isError, `remove answered ${removed.text}`)
      const readRemoved = yield* agent.call("files", {
        action: "read",
        path: "a.txt",
      })
      yield* expectThat(
        readRemoved.isError || !readRemoved.text.includes("alpha"),
        `read after remove returned ${readRemoved.text}`,
      )
      const editRemoved = yield* agent.call("files", {
        action: "edit",
        path: "a.txt",
        old: "alpha",
        new: "resurrected",
      })
      yield* expectThat(
        editRemoved.isError,
        `edit after remove should fail, got ${editRemoved.text}`,
      )
      const readOtherFolder = yield* agent.call("files", {
        action: "read",
        path: "other",
      })
      yield* expectThat(
        !readOtherFolder.isError && readOtherFolder.text.includes("d.txt"),
        `un-checked-out folder read returned ${readOtherFolder.text}`,
      )
    }),
  )
  yield* completeScenario(scenario)
})

const concurrentEditsCheckoutAndOpenStayConsistent = Effect.gen(function* () {
  const scenario = yield* startScenario("concurrent-holo-operations")
  const repo = yield* personRepository(scenario, {
    "a.txt": "SLOT1=init\nSLOT2=init\nSLOT3=init\n",
  })
  const agent = yield* mcpClient(scenario, repo, ["--branch", "race-edit"])
  yield* scenario.checkpoint(
    "parallel-disjoint-edits-keep-both",
    Effect.gen(function* () {
      const [first, second] = yield* Effect.all(
        [
          agent.call("files", {
            action: "edit",
            path: "a.txt",
            old: "SLOT1=init",
            new: "SLOT1=one",
          }),
          agent.call("files", {
            action: "edit",
            path: "a.txt",
            old: "SLOT2=init",
            new: "SLOT2=two",
          }),
        ],
        { concurrency: "unbounded" },
      )
      yield* expectThat(
        !first.isError && !second.isError,
        `edits answered ${first.text} and ${second.text}`,
      )
      const shown = yield* agent.call("files", {
        action: "read",
        path: "a.txt",
      })
      yield* expectThat(
        shown.text.includes("SLOT1=one") && shown.text.includes("SLOT2=two"),
        `read after parallel edits returned ${shown.text}`,
      )
    }),
  )
  yield* scenario.checkpoint(
    "parallel-checkout-and-write-reach-checkout-disk",
    Effect.gen(function* () {
      const writer = yield* mcpClient(scenario, repo, [
        "--branch",
        "race-checkout",
      ])
      const [checkedOut, written] = yield* Effect.all(
        [
          writer.call("files", { action: "checkout", folders: "all" }),
          writer.call("files", {
            action: "write",
            path: "a.txt",
            text: "written-during-checkout\n",
          }),
        ],
        { concurrency: "unbounded" },
      )
      yield* expectThat(
        !checkedOut.isError && !written.isError,
        `checkout/write answered ${checkedOut.text} and ${written.text}`,
      )
      const dir = yield* checkoutOf(scenario, "race-checkout")
      yield* expectThat(
        read(`${dir}/a.txt`) === "written-during-checkout\n",
        `checkout disk holds ${read(`${dir}/a.txt`)}`,
      )
      const shown = yield* writer.call("files", {
        action: "read",
        path: "a.txt",
      })
      yield* expectThat(
        shown.text.includes("written-during-checkout"),
        `read returned ${shown.text}`,
      )
    }),
  )
  yield* scenario.checkpoint(
    "parallel-open-keeps-branch-names-unique",
    Effect.gen(function* () {
      const [openA, openB] = yield* Effect.all(
        [
          holo(scenario, ["checkout", "dup-name", "--from", "race-edit"]),
          holo(scenario, ["checkout", "dup-name", "--from", "race-edit"]),
        ],
        { concurrency: "unbounded" },
      )
      yield* expectThat(
        openA.code === 0 &&
          openB.code === 0 &&
          openA.stdout.trim() === openB.stdout.trim(),
        `parallel checkout answered (${String(openA.code)}: ${openA.stdout}${openA.stderr}) and (${String(openB.code)}: ${openB.stdout}${openB.stderr})`,
      )
      const listed = yield* holo(scenario, ["ls"])
      const matches = listed.stdout
        .split("\n")
        .filter((line) => line.includes("dup-name"))
      yield* expectThat(
        matches.length === 1,
        `holo ls listed dup-name ${String(matches.length)} times:\n${listed.stdout}`,
      )
    }),
  )
  yield* completeScenario(scenario)
})

describe("developer-flow", () => {
  it.live("an-agent-merges-only-its-changes-and-keeps-the-persons-edit", () =>
    anAgentMergesOnlyItsChangesAndKeepsThePersonsEdit.pipe(
      Effect.ensuring(stopHosts()),
    ),
  )
  it.live("a-clashing-merge-names-the-paths-and-lands-nothing", () =>
    aClashingMergeNamesThePathsAndLandsNothing.pipe(
      Effect.ensuring(stopHosts()),
    ),
  )
  it.live("a-third-agent-builds-on-a-branch-and-merges-back-into-it", () =>
    aThirdAgentBuildsOnABranchAndMergesBackIntoIt.pipe(
      Effect.ensuring(stopHosts()),
    ),
  )
  it.live("restore-undoes-a-turn-and-can-itself-be-undone", () =>
    restoreUndoesATurnAndCanItselfBeUndone.pipe(Effect.ensuring(stopHosts())),
  )
  it.live("a-new-checkout-starts-warm", () =>
    aNewCheckoutStartsWarm.pipe(Effect.ensuring(stopHosts())),
  )
  it.live("holo-run-starts-an-agent-in-its-own-checkout", () =>
    holoRunStartsAnAgentInItsOwnCheckout.pipe(Effect.ensuring(stopHosts())),
  )
  it.live("the-host-is-private", () =>
    theHostIsPrivate.pipe(Effect.ensuring(stopHosts())),
  )
  it.live("a-jujutsu-merge-lands-under-the-working-copy", () =>
    aJujutsuMergeLandsUnderTheWorkingCopy.pipe(Effect.ensuring(stopHosts())),
  )
  it.live("removing-a-checked-out-file-reads-missing", () =>
    removingACheckedOutFileReadsMissing.pipe(Effect.ensuring(stopHosts())),
  )
  it.live("concurrent-edits-checkout-and-open-stay-consistent", () =>
    concurrentEditsCheckoutAndOpenStayConsistent.pipe(
      Effect.ensuring(stopHosts()),
    ),
  )
})
