import type {
  AdapterContext,
  AdapterFixtureFailure,
  AdapterPackage,
  Files,
} from "#holo/adapter"
import { BUILT_IN_ADAPTERS } from "#holo/core/core"
import { hashBlob, treeOf } from "#holo/git"
import { type HoloApi, startHolo } from "#holo/library"
import type { Repository } from "#holo/store/store"
import { Cause, Data, Effect, Exit, FileSystem, Path } from "effect"

class CheckFailed extends Data.TaggedError("CheckFailed")<{
  readonly message: string
}> {}

class CheckSkipped extends Data.TaggedError("CheckSkipped")<{
  readonly message: string
}> {}

type CheckOutcome = {
  readonly name: string
  readonly status: "ok" | "failed" | "skipped"
  readonly detail: string
}

const START: Files = {
  "src/app.ts": "export const app = 1\n",
  "docs/readme.md": "readme\n",
}

const IDENTITY = { name: "holo adapter check", email: "check@holo.invalid" }

const NO_RESOLUTIONS = new Map<string, "branch" | "onto">()

const expect = (holds: boolean, message: string) =>
  holds ? Effect.void : Effect.fail(new CheckFailed({ message }))

const bytes = (text: string) => new TextEncoder().encode(text)

type Bench = {
  readonly holo: HoloApi
  readonly pack: AdapterPackage
  readonly scratch: string
  readonly fresh: (
    name: string,
    files?: Files,
  ) => Effect.Effect<
    {
      readonly dir: string
      readonly id: string
      readonly repository: Repository
    },
    AdapterFixtureFailure,
    FileSystem.FileSystem | Path.Path
  >
  readonly text: (
    file: string,
  ) => Effect.Effect<string | null, never, FileSystem.FileSystem>
}

const contextOf = (bench: Bench, repository: Repository): AdapterContext => ({
  root: repository.path,
  custody: repository.custody,
  ownsCustody: true,
  scratch: bench.scratch,
  identity: IDENTITY,
})

const checkedOut = (bench: Bench, repository: string, name: string) =>
  Effect.gen(function* () {
    const branch = yield* bench.holo.open(repository, { name })
    const done = yield* bench.holo.checkout(branch.id, { folders: "all" })
    return { branch, dir: done.checkout.dir }
  })

const merged = (bench: Bench, branch: string, message: string) =>
  bench.holo.merge(branch, {
    onto: null,
    paths: null,
    message,
    resolutions: NO_RESOLUTIONS,
  })

const detect = (bench: Bench) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const repo = yield* bench.fresh("detect")
    const found = yield* bench.pack.adapter.detect(repo.dir)
    const real = yield* fileSystem.realPath(repo.dir)
    yield* expect(
      found !== null &&
        found.kind === bench.pack.adapter.kind &&
        found.root === real,
      `detect in a fresh repository at ${real} answered ${JSON.stringify(found)}; it should name the root ${real} and the kind ${bench.pack.adapter.kind}.`,
    )
    const empty = path.join(path.dirname(repo.dir), "not-a-repository")
    yield* fileSystem.makeDirectory(empty, { recursive: true })
    const none = yield* bench.pack.adapter.detect(empty)
    yield* expect(
      none === null,
      `detect in an empty folder answered ${JSON.stringify(none)}; it should answer null.`,
    )
    return "finds the repository's root and nothing in an empty folder"
  })

const attachAndCapture = (bench: Bench) =>
  Effect.gen(function* () {
    const repo = yield* bench.fresh("capture")
    const head = yield* bench.holo.capture(repo.id)
    yield* expect(
      head.commit === head.folder,
      `a clean folder captured as commit ${head.commit} with a different folder ${head.folder}; a clean folder is its commit.`,
    )
    yield* bench.pack.fixture.commit(
      repo.dir,
      { "docs/readme.md": "moved\n" },
      "the person's commit",
    )
    const moved = yield* bench.holo.capture(repo.id)
    yield* expect(
      moved.commit !== head.commit,
      `after the person committed, capture still answered ${head.commit}.`,
    )
    return "registers the repository and captures each new commit"
  })

const checkout = (bench: Bench) =>
  Effect.gen(function* () {
    const repo = yield* bench.fresh("checkout")
    const { dir } = yield* checkedOut(bench, repo.id, "check-checkout")
    for (const [name, text] of Object.entries(START)) {
      const held = yield* bench.text(`${dir}/${name}`)
      yield* expect(
        held === text,
        `the checkout holds ${JSON.stringify(held)} at ${name}, not ${JSON.stringify(text)}.`,
      )
    }
    return "lays out the head's files"
  })

const widen = (bench: Bench) =>
  Effect.gen(function* () {
    if (bench.pack.adapter.widen === undefined)
      return yield* new CheckSkipped({
        message: "the adapter has no widen, so every checkout is whole",
      })
    const repo = yield* bench.fresh("widen")
    const branch = yield* bench.holo.open(repo.id, { name: "check-widen" })
    const narrow = yield* bench.holo.checkout(branch.id, { folders: ["src"] })
    yield* expect(
      (yield* bench.text(`${narrow.checkout.dir}/docs/readme.md`)) === null,
      "a checkout of src alone also holds docs/readme.md.",
    )
    const wide = yield* bench.holo.checkout(branch.id, { folders: "all" })
    yield* expect(
      (yield* bench.text(`${wide.checkout.dir}/docs/readme.md`)) ===
        START["docs/readme.md"],
      "widening the checkout to every folder did not bring docs/readme.md.",
    )
    return "a narrow checkout widens to the whole tree"
  })

const publish = (bench: Bench) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const repo = yield* bench.fresh("publish")
    const { branch } = yield* checkedOut(bench, repo.id, "check-publish")
    yield* bench.holo.write(
      branch.id,
      "src/app.ts",
      bytes("export const app = 2\n"),
    )
    yield* fileSystem.writeFileString(
      `${repo.dir}/docs/readme.md`,
      "the person's edit\n",
    )
    const result = yield* merged(bench, branch.id, "check publish")
    yield* expect(
      result.kind === "merged",
      `the merge answered ${result.kind}, not merged.`,
    )
    yield* expect(
      (yield* bench.text(`${repo.dir}/src/app.ts`)) ===
        "export const app = 2\n",
      "the merge said it landed, but the person's folder does not hold the branch's src/app.ts.",
    )
    yield* expect(
      (yield* bench.text(`${repo.dir}/docs/readme.md`)) ===
        "the person's edit\n",
      "the merge did not keep the person's uncommitted edit to docs/readme.md.",
    )
    const head = yield* bench.holo.capture(repo.id)
    yield* expect(
      result.kind === "merged" && head.commit === result.commit,
      `after the merge the folder sits on ${head.commit}, not the merge's commit.`,
    )
    return "a merge lands in the folder on top of the person's edits"
  })

const clash = (bench: Bench) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const repo = yield* bench.fresh("clash")
    const { branch } = yield* checkedOut(bench, repo.id, "check-clash")
    yield* bench.holo.write(
      branch.id,
      "src/app.ts",
      bytes("export const app = 3\n"),
    )
    yield* fileSystem.writeFileString(
      `${repo.dir}/src/app.ts`,
      "the person's line\n",
    )
    const before = yield* bench.holo.capture(repo.id)
    const result = yield* merged(bench, branch.id, "check clash")
    yield* expect(
      result.kind === "conflict" && result.person,
      `a merge over the person's uncommitted edit to the same file answered ${result.kind}; it should stop at the person's edit.`,
    )
    yield* expect(
      (yield* bench.text(`${repo.dir}/src/app.ts`)) === "the person's line\n",
      "a merge that stopped still changed the person's src/app.ts.",
    )
    const after = yield* bench.holo.capture(repo.id)
    yield* expect(
      after.commit === before.commit,
      "a merge that stopped still moved the folder's commit.",
    )
    return "a merge over the person's edit to the same file lands nothing"
  })

const conflict = (bench: Bench) =>
  Effect.gen(function* () {
    const repo = yield* bench.fresh("conflict")
    const first = yield* checkedOut(bench, repo.id, "check-first")
    const second = yield* checkedOut(bench, repo.id, "check-second")
    yield* bench.holo.write(
      first.branch.id,
      "src/app.ts",
      bytes("export const app = 4\n"),
    )
    yield* bench.holo.write(
      second.branch.id,
      "src/app.ts",
      bytes("export const app = 5\n"),
    )
    const landed = yield* merged(bench, first.branch.id, "first")
    yield* expect(
      landed.kind === "merged",
      `the first branch's merge answered ${landed.kind}.`,
    )
    const stopped = yield* merged(bench, second.branch.id, "second")
    yield* expect(
      stopped.kind === "conflict" && !stopped.person,
      `two branches changing the same line answered ${stopped.kind} for the second; it should be a conflict between branches.`,
    )
    return "two branches changing the same line conflict"
  })

const disjoint = (bench: Bench) =>
  Effect.gen(function* () {
    const repo = yield* bench.fresh("disjoint")
    const first = yield* checkedOut(bench, repo.id, "check-app")
    const second = yield* checkedOut(bench, repo.id, "check-docs")
    yield* bench.holo.write(
      first.branch.id,
      "src/app.ts",
      bytes("export const app = 6\n"),
    )
    yield* bench.holo.write(
      second.branch.id,
      "docs/readme.md",
      bytes("documented\n"),
    )
    const one = yield* merged(bench, first.branch.id, "app")
    const two = yield* merged(bench, second.branch.id, "docs")
    yield* expect(
      one.kind === "merged" && two.kind === "merged",
      `branches changing different files answered ${one.kind} and ${two.kind}.`,
    )
    yield* expect(
      (yield* bench.text(`${repo.dir}/src/app.ts`)) ===
        "export const app = 6\n" &&
        (yield* bench.text(`${repo.dir}/docs/readme.md`)) === "documented\n",
      "the folder does not hold both branches' files.",
    )
    return "branches changing different files both land"
  })

const moved = (bench: Bench) =>
  Effect.gen(function* () {
    const repo = yield* bench.fresh("moved")
    const { branch } = yield* checkedOut(bench, repo.id, "check-moved")
    yield* bench.holo.write(
      branch.id,
      "src/app.ts",
      bytes("export const app = 7\n"),
    )
    yield* bench.pack.fixture.commit(
      repo.dir,
      { "docs/readme.md": "committed meanwhile\n" },
      "the person's commit",
    )
    const result = yield* merged(bench, branch.id, "after the person")
    yield* expect(
      result.kind === "merged",
      `a merge after the person committed answered ${result.kind}.`,
    )
    yield* expect(
      (yield* bench.text(`${repo.dir}/src/app.ts`)) ===
        "export const app = 7\n" &&
        (yield* bench.text(`${repo.dir}/docs/readme.md`)) ===
          "committed meanwhile\n",
      "the folder lost the person's commit or the branch's change.",
    )
    return "a merge after the person committed lands on their commit"
  })

const changes = (bench: Bench) =>
  Effect.gen(function* () {
    const repo = yield* bench.fresh("changes")
    const from = (yield* bench.holo.capture(repo.id)).commit
    yield* bench.pack.fixture.commit(
      repo.dir,
      {
        "src/app.ts": "export const app = 3\n",
        "docs/readme.md": null,
        "src/added.ts": "export const added = 1\n",
      },
      "three changes",
    )
    const to = (yield* bench.holo.capture(repo.id)).commit
    const context = contextOf(bench, repo.repository)
    const all = yield* bench.pack.adapter.changes(context, {
      from,
      to,
      paths: [],
    })
    const seen = all.map((entry) => `${entry.status} ${entry.path}`).toSorted()
    const wanted = ["A src/added.ts", "D docs/readme.md", "M src/app.ts"]
    yield* expect(
      seen.join("|") === wanted.join("|"),
      `changes from ${from} to ${to} answered ${JSON.stringify(seen)}, not ${JSON.stringify(wanted)}.`,
    )
    const custody = repo.repository.custody
    const objects = new Map<string, readonly [string | null, string | null]>([
      [
        "src/app.ts",
        [
          yield* hashBlob(custody, bytes(START["src/app.ts"] ?? "")),
          yield* hashBlob(custody, bytes("export const app = 3\n")),
        ],
      ],
      [
        "docs/readme.md",
        [yield* hashBlob(custody, bytes(START["docs/readme.md"] ?? "")), null],
      ],
      [
        "src/added.ts",
        [null, yield* hashBlob(custody, bytes("export const added = 1\n"))],
      ],
    ])
    for (const entry of all) {
      const [before, after] = objects.get(entry.path) ?? [null, null]
      yield* expect(
        (before === null || entry.oldObject === before) &&
          (after === null ||
            (entry.newObject === after && entry.newMode === "100644")),
        `changes named ${entry.path} with objects ${entry.oldObject} to ${entry.newObject} (mode ${entry.newMode}); the files are ${String(before)} to ${String(after)} (mode 100644).`,
      )
    }
    const againstTree = yield* bench.pack.adapter.changes(context, {
      from,
      to: yield* treeOf(custody, to),
      paths: [],
    })
    yield* expect(
      againstTree
        .map((entry) => `${entry.status} ${entry.path}`)
        .toSorted()
        .join("|") === wanted.join("|"),
      "changes from a commit to the next commit's tree id does not answer what changes to the commit answers; holo passes tree ids as well as commits.",
    )
    const narrow = yield* bench.pack.adapter.changes(context, {
      from,
      to,
      paths: ["docs"],
    })
    yield* expect(
      narrow.map((entry) => entry.path).join("|") === "docs/readme.md",
      `changes under docs answered ${JSON.stringify(narrow.map((entry) => entry.path))}, not only docs/readme.md.`,
    )
    return "names each added, changed and removed path, and only those under the paths asked"
  })

const publishMoved = (bench: Bench) =>
  Effect.gen(function* () {
    const repo = yield* bench.fresh("publish-moved")
    const expected = (yield* bench.holo.capture(repo.id)).commit
    const branch = yield* bench.holo.open(repo.id, {
      name: "check-publish-moved",
    })
    yield* bench.holo.write(
      branch.id,
      "src/app.ts",
      bytes("export const app = 9\n"),
    )
    const sealed = yield* bench.holo.seal(branch.id)
    yield* bench.pack.fixture.commit(
      repo.dir,
      { "docs/readme.md": "committed after the capture\n" },
      "the person's commit",
    )
    const answer = yield* bench.pack.adapter.publish(
      contextOf(bench, repo.repository),
      { expected, next: sealed.commit, dryRun: false },
    )
    yield* expect(
      answer.kind === "moved",
      `publish expecting ${expected} after the person committed answered ${answer.kind}; it should answer moved and leave the folder alone.`,
    )
    yield* expect(
      (yield* bench.text(`${repo.dir}/docs/readme.md`)) ===
        "committed after the capture\n" &&
        (yield* bench.text(`${repo.dir}/src/app.ts`)) === START["src/app.ts"],
      "publish wrote into a folder that had moved on: the person's commit or files were replaced.",
    )
    return "a folder that moved since its capture is left alone"
  })

const lineMoved = (bench: Bench) =>
  Effect.gen(function* () {
    const makeLine = bench.pack.fixture.line
    const lines = bench.pack.adapter.lines
    if (lines === undefined || makeLine === undefined)
      return yield* new CheckSkipped({
        message:
          "the adapter has no lines, or its fixture cannot make one, so nothing advances",
      })
    const repo = yield* bench.fresh("line-moved")
    yield* makeLine(repo.dir, "release")
    const context = contextOf(bench, repo.repository)
    const branch = yield* bench.holo.open(repo.id, {
      name: "check-line-moved",
      start: { kind: "line", name: "release" },
    })
    yield* bench.holo.write(
      branch.id,
      "src/app.ts",
      bytes("export const app = 10\n"),
    )
    const sealed = yield* bench.holo.seal(branch.id)
    const tip = yield* lines.tip(context, "release")
    yield* bench.pack.fixture.commit(
      repo.dir,
      { "docs/readme.md": "elsewhere\n" },
      "a commit off the line",
    )
    const elsewhere = (yield* bench.holo.capture(repo.id)).commit
    const answer = yield* bench.pack.adapter.advance(context, {
      line: "release",
      expected: elsewhere,
      next: sealed.commit,
    })
    yield* expect(
      answer === "moved",
      `advance expecting ${elsewhere}, where the line is not, answered ${answer}; it should answer moved.`,
    )
    const after = yield* lines.tip(context, "release")
    yield* expect(
      after === tip,
      `advance moved the line from ${String(tip)} to ${String(after)} although it was not where expected.`,
    )
    return "a line that is not where expected stays where it is"
  })

const line = (bench: Bench) =>
  Effect.gen(function* () {
    const makeLine = bench.pack.fixture.line
    if (bench.pack.adapter.lines === undefined || makeLine === undefined)
      return yield* new CheckSkipped({
        message:
          "the adapter has no lines, or its fixture cannot make one, so merges go to the folder only",
      })
    const repo = yield* bench.fresh("line")
    yield* makeLine(repo.dir, "release")
    const onLine = { kind: "line", name: "release" } as const
    const branch = yield* bench.holo.open(repo.id, {
      name: "check-line",
      start: onLine,
    })
    yield* bench.holo.write(
      branch.id,
      "src/app.ts",
      bytes("export const app = 8\n"),
    )
    const result = yield* bench.holo.merge(branch.id, {
      onto: onLine,
      paths: null,
      message: "onto the line",
      resolutions: NO_RESOLUTIONS,
    })
    yield* expect(
      result.kind === "merged",
      `a merge onto the line answered ${result.kind}.`,
    )
    yield* expect(
      (yield* bench.text(`${repo.dir}/src/app.ts`)) === START["src/app.ts"],
      "a merge onto another line changed the person's folder.",
    )
    const later = yield* bench.holo.open(repo.id, {
      name: "check-line-later",
      start: onLine,
    })
    const done = yield* bench.holo.checkout(later.id, { folders: "all" })
    yield* expect(
      (yield* bench.text(`${done.checkout.dir}/src/app.ts`)) ===
        "export const app = 8\n",
      "a branch started from the line after the merge does not hold the merged change, so the line did not move.",
    )
    const again = yield* bench.holo.merge(branch.id, {
      onto: onLine,
      paths: null,
      message: "again",
      resolutions: NO_RESOLUTIONS,
    })
    yield* expect(
      again.kind === "nothing",
      `merging the same branch onto the line again answered ${again.kind}, not nothing.`,
    )
    return "a merge onto a named line moves the line and leaves the folder"
  })

const release = (bench: Bench) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const repo = yield* bench.fresh("release")
    const { branch, dir } = yield* checkedOut(bench, repo.id, "check-release")
    yield* bench.holo.drop(branch.id)
    yield* expect(
      !(yield* fileSystem.exists(dir)),
      `dropping the branch left its checkout ${dir}.`,
    )
    return "dropping a branch removes its checkout"
  })

const materialize = (bench: Bench) =>
  Effect.gen(function* () {
    const repo = yield* bench.fresh("materialize", {
      ...START,
      ".gitignore": "out/\n",
      ".holo/prewarm.sh":
        "mkdir -p out && echo made > out/made.txt && test -f src/app.ts\n",
    })
    const built = yield* bench.holo
      .prewarm(repo.id)
      .pipe(
        Effect.mapError((failure) =>
          failure._tag === "HoloRefused" && failure.code === "no_sandbox"
            ? new CheckSkipped({ message: failure.message })
            : failure,
        ),
      )
    yield* expect(
      built.base.outputs.includes("out"),
      `prewarm kept ${JSON.stringify(built.base.outputs)}, not out: the folder it ran in did not hold the head's files.`,
    )
    const { dir } = yield* checkedOut(bench, repo.id, "check-warm")
    yield* expect(
      (yield* bench.text(`${dir}/out/made.txt`)) === "made\n",
      "a checkout after prewarm does not start with out/made.txt.",
    )
    return "prewarm runs in the head's files and a checkout starts warm"
  })

const materializeNamed = (bench: Bench) =>
  Effect.gen(function* () {
    const repo = yield* bench.fresh("materialize-named")
    const commit = (yield* bench.holo.capture(repo.id)).commit
    const context = contextOf(bench, repo.repository)
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const named = path.join(bench.scratch, "materialize-named")
    const none = path.join(bench.scratch, "materialize-none")
    for (const dir of [named, none])
      yield* fileSystem.makeDirectory(dir, { recursive: true })
    yield* bench.pack.adapter.materialize(context, {
      commit,
      dir: named,
      paths: ["src/app.ts"],
    })
    yield* bench.pack.adapter.materialize(context, {
      commit,
      dir: none,
      paths: [],
    })
    yield* expect(
      (yield* bench.text(path.join(named, "src/app.ts"))) ===
        START["src/app.ts"] &&
        (yield* bench.text(path.join(named, "docs/readme.md"))) === null,
      "materialize of src/app.ts did not write exactly that file.",
    )
    yield* expect(
      (yield* fileSystem.readDirectory(none)).length === 0,
      "materialize of no paths wrote files.",
    )
    return "materialize writes the named files, and none for an empty list"
  })

const CHECKS = [
  { name: "detect", run: detect },
  { name: "attach and capture", run: attachAndCapture },
  { name: "checkout", run: checkout },
  { name: "widen", run: widen },
  { name: "seal, merge and publish", run: publish },
  { name: "publish over the person's edit", run: clash },
  { name: "prepare a conflicting merge", run: conflict },
  { name: "prepare merges of different files", run: disjoint },
  { name: "publish after the person committed", run: moved },
  { name: "publish onto a moved folder", run: publishMoved },
  { name: "changes", run: changes },
  { name: "advance a named line", run: line },
  { name: "advance a moved line", run: lineMoved },
  { name: "release", run: release },
  { name: "materialize", run: materialize },
  { name: "materialize named files", run: materializeNamed },
] as const

const described = (cause: Cause.Cause<unknown>) => {
  const failure = Cause.findErrorOption(cause)
  if (failure._tag === "Some") {
    const error = failure.value
    return typeof error === "object" && error !== null && "message" in error
      ? String(error.message)
      : String(error)
  }
  return Cause.pretty(cause).split("\n")[0] ?? "it failed"
}

export const checkAdapter = (pack: AdapterPackage) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "holo-adapter-check-",
      })
      const builtIn = BUILT_IN_ADAPTERS.includes(pack.adapter)
      const holo = yield* startHolo({
        root: path.join(scratch, "state"),
        adapters: builtIn ? [] : [pack.adapter],
      })
      const adapterScratch = path.join(
        yield* fileSystem.realPath(scratch),
        "adapter-scratch",
      )
      yield* fileSystem.makeDirectory(adapterScratch, { recursive: true })
      const bench: Bench = {
        holo,
        pack,
        scratch: adapterScratch,
        fresh: (name, files = START) =>
          Effect.gen(function* () {
            const dir = path.join(scratch, "repositories", name, "repo")
            yield* fileSystem.makeDirectory(dir, { recursive: true })
            yield* pack.fixture.create(dir, files)
            const repository = yield* holo.register(dir)
            if (repository.kind !== pack.adapter.kind)
              return yield* new CheckFailed({
                message: `holo took the fixture's repository for ${repository.kind}, not ${pack.adapter.kind}: another adapter's detect claimed it first.`,
              })
            return { dir, id: repository.id, repository }
          }),
        text: (file) =>
          fileSystem
            .readFileString(file)
            .pipe(Effect.orElseSucceed((): string | null => null)),
      }
      const outcomes: Array<CheckOutcome> = []
      for (const check of CHECKS) {
        const exit = yield* Effect.exit(check.run(bench))
        if (Exit.isSuccess(exit)) {
          outcomes.push({ name: check.name, status: "ok", detail: exit.value })
          continue
        }
        const skipped = Cause.findErrorOption(exit.cause)
        if (skipped._tag === "Some" && skipped.value instanceof CheckSkipped) {
          outcomes.push({
            name: check.name,
            status: "skipped",
            detail: skipped.value.message,
          })
          continue
        }
        outcomes.push({
          name: check.name,
          status: "failed",
          detail: described(exit.cause),
        })
      }
      return outcomes
    }),
  )
