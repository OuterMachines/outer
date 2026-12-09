import { inScratch } from "#holo/adapters/custody"
import { cloneTree } from "#holo/core/clone"
import { type Core, now } from "#holo/core/core"
import { refreshHead } from "#holo/core/repositories"
import { type Covering, covers, refused } from "#holo/core/rules"
import { platformSandbox, runSandboxed } from "#holo/core/sandbox"
import { custodyGit } from "#holo/git"
import type { PrewarmBase, Repository } from "#holo/store/store"
import { Effect, FileSystem, Path } from "effect"

const PREWARM_SECONDS = 900

type Prewarmed = {
  readonly base: PrewarmBase
  readonly built: boolean
  readonly seconds: number
}

const scriptAt = (core: Core, repository: Repository, folder: string) =>
  core
    .reader(repository)
    .read(`${folder}:${repository.prewarmScript}`)
    .pipe(
      Effect.map((found) => found.kind === "object" && found.type === "blob"),
      Effect.orElseSucceed(() => false),
    )

const ignoredOutputs = (
  core: Core,
  repository: Repository,
  input: { readonly folder: string; readonly tree: string },
) =>
  Effect.gen(function* () {
    const context = yield* core.contextOf(repository)
    return yield* inScratch(context, "outputs", (scratch) =>
      Effect.gen(function* () {
        const env = { GIT_INDEX_FILE: `${scratch}/index` }
        yield* custodyGit(repository.custody, {
          args: ["read-tree", input.folder],
          env,
        })
        const listed = yield* custodyGit(repository.custody, {
          args: [
            "--work-tree",
            input.tree,
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
          ],
          cwd: input.tree,
          env,
        })
        return listed
          .split("\0")
          .filter((entry) => entry !== "")
          .map((entry) => entry.replace(/\/$/u, ""))
          .sort()
      }),
    )
  })

export const buildPrewarm = (
  core: Core,
  repository: Repository,
  options: { readonly force?: boolean } = {},
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const head = yield* refreshHead(core, repository, { fresh: true })
    if (!(yield* scriptAt(core, repository, head.folder)))
      return yield* refused(
        "no_prewarm_script",
        `${repository.path} has no ${repository.prewarmScript}: write one that installs what a checkout needs, such as bun install, and run holo prewarm again.`,
      )
    const known = (yield* core.store.prewarmBasesOf(repository.id)).find(
      (row) => row.commit === head.folder,
    )
    if (
      known !== undefined &&
      options.force !== true &&
      (yield* fileSystem.exists(known.dir))
    )
      return { base: known, built: false, seconds: 0 } satisfies Prewarmed
    const dir = path.join(core.places.bases, repository.id, core.newId("p"))
    const tree = path.join(dir, "tree")
    const home = path.join(dir, "home")
    const temporary = path.join(dir, "tmp")
    for (const folder of [tree, home, temporary])
      yield* fileSystem
        .makeDirectory(folder, { recursive: true })
        .pipe(Effect.orDie)
    const adapter = yield* core.adapterOf(repository.kind)
    const context = yield* core.contextOf(repository)
    yield* adapter.materialize(context, {
      commit: head.folder,
      dir: tree,
      paths: null,
    })
    const sandbox = yield* platformSandbox
    const missing = yield* sandbox.missing
    if (missing !== null) return yield* refused("no_sandbox", missing)
    const started = Date.now()
    const ran = yield* runSandboxed(sandbox, {
      script: path.join(tree, repository.prewarmScript),
      cwd: tree,
      writable: [tree, home, temporary],
      env: {
        HOME: home,
        TMPDIR: temporary,
        XDG_CACHE_HOME: path.join(home, ".cache"),
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: process.env.LANG ?? "C.UTF-8",
        HOLO_PREWARM: "1",
      },
      log: path.join(dir, "prewarm.log"),
      seconds: PREWARM_SECONDS,
    })
    const seconds = (Date.now() - started) / 1000
    if (ran.timedOut || ran.exitCode !== 0) {
      yield* fileSystem.remove(dir, { recursive: true }).pipe(Effect.ignore)
      return yield* refused(
        "prewarm_failed",
        ran.timedOut
          ? `${repository.prewarmScript} ran longer than ${String(PREWARM_SECONDS)} seconds in the ${sandbox.name} sandbox and was stopped.`
          : `${repository.prewarmScript} exited with ${String(ran.exitCode)} in the ${sandbox.name} sandbox:\n${ran.tail}`,
      )
    }
    const outputs = yield* ignoredOutputs(core, repository, {
      folder: head.folder,
      tree,
    })
    const base: PrewarmBase = {
      repository: repository.id,
      commit: head.folder,
      dir,
      outputs,
      builtAt: now(),
    }
    yield* core.store.putPrewarmBase(base)
    yield* core.store.log({
      repository: repository.id,
      branch: null,
      operation: "prewarm",
      detail: { commit: head.folder, outputs, seconds },
    })
    return { base, built: true, seconds } satisfies Prewarmed
  })

export const warmCheckout = (
  core: Core,
  repository: Repository,
  input: {
    readonly dir: string
    readonly covering: Covering
    readonly commit: string
  },
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (!core.prewarm) return { from: null, cloned: [] }
    const bases = yield* core.store.prewarmBasesOf(repository.id)
    const chosen =
      bases.find((row) => row.commit === input.commit) ?? bases.at(-1)
    if (chosen === undefined) return { from: null, cloned: [] }
    const cloned: Array<string> = []
    for (const output of chosen.outputs) {
      if (!covers(input.covering, output)) continue
      const from = path.join(chosen.dir, "tree", output)
      const to = path.join(input.dir, output)
      if (!(yield* fileSystem.exists(from))) continue
      if (yield* fileSystem.exists(to)) continue
      yield* cloneTree(from, to)
      cloned.push(output)
    }
    return { from: chosen.commit, cloned }
  })
