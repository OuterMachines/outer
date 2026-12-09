import type { FolderAdapter } from "#holo/adapter"
import { guardCustody, inScratch, refuse } from "#holo/adapters/custody"
import { mergeChangesOnto } from "#holo/adapters/merge-files"
import { custodyGit, diffTrees } from "#holo/git"
import { Effect, FileSystem, Option, Path } from "effect"

export const worktreeGitDir = (dir: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const pointer = yield* fileSystem
      .readFileString(path.join(dir, ".git"))
      .pipe(Effect.orElseSucceed(() => ""))
    const named = /^gitdir: (.+)$/mu.exec(pointer)?.[1]
    if (named === undefined)
      return yield* refuse(`${dir} is not a holo checkout.`)
    return path.resolve(dir, named.trim())
  })

const writeSparse = (gitDir: string, patterns: ReadonlyArray<string> | null) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem
      .makeDirectory(path.join(gitDir, "info"), { recursive: true })
      .pipe(Effect.orDie)
    yield* fileSystem
      .writeFileString(
        path.join(gitDir, "info", "sparse-checkout"),
        `${(patterns ?? ["/*"]).join("\n")}\n`,
      )
      .pipe(Effect.orDie)
  })

const SPARSE = [
  "-c",
  "core.sparseCheckout=true",
  "-c",
  "core.sparseCheckoutCone=false",
]

export const moveWorktreeHead = (
  dir: string,
  input: {
    readonly to: string
    readonly patterns: ReadonlyArray<string> | null
  },
) =>
  Effect.gen(function* () {
    const gitDir = yield* worktreeGitDir(dir)
    yield* writeSparse(gitDir, input.patterns)
    yield* custodyGit(gitDir, {
      args: ["update-ref", "--no-deref", "HEAD", input.to],
    })
    yield* custodyGit(gitDir, {
      args: [...SPARSE, "--work-tree", dir, "read-tree", "--reset", "HEAD"],
    })
    yield* custodyGit(gitDir, {
      args: [
        ...SPARSE,
        "--work-tree",
        dir,
        "update-index",
        "--refresh",
        "-q",
        "--ignore-missing",
      ],
      cwd: dir,
    }).pipe(Effect.ignore)
  })

export const worktreeAdapter = {
  checkout: (context, input) =>
    Effect.gen(function* () {
      yield* guardCustody(context)
      yield* custodyGit(context.custody, {
        args: [
          "worktree",
          "add",
          "--quiet",
          "--no-checkout",
          "--detach",
          input.dir,
          input.head,
        ],
      })
      const gitDir = yield* worktreeGitDir(input.dir)
      yield* writeSparse(gitDir, input.patterns)
      yield* custodyGit(gitDir, {
        args: [...SPARSE, "--work-tree", input.dir, "read-tree", "-mu", "HEAD"],
      })
    }),
  widen: (context, input) =>
    Effect.gen(function* () {
      yield* guardCustody(context)
      const gitDir = yield* worktreeGitDir(input.dir)
      yield* writeSparse(gitDir, input.patterns)
      yield* custodyGit(gitDir, {
        args: [...SPARSE, "--work-tree", input.dir, "read-tree", "-mu", "HEAD"],
      })
    }),
  release: (context, dir) =>
    Effect.gen(function* () {
      yield* guardCustody(context)
      yield* custodyGit(context.custody, {
        args: ["worktree", "remove", "--force", dir],
      }).pipe(Effect.ignore)
      yield* custodyGit(context.custody, { args: ["worktree", "prune"] })
    }),
  seal: (context, dir) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* guardCustody(context)
      const gitDir = yield* worktreeGitDir(dir)
      const head = yield* custodyGit(gitDir, {
        args: ["rev-parse", "--verify", "HEAD^{commit}"],
      })
      const tree = yield* inScratch(context, "seal", (folder) =>
        Effect.gen(function* () {
          const index = path.join(folder, "index")
          const kept = path.join(gitDir, "index")
          if (yield* fileSystem.exists(kept)) {
            const info = yield* fileSystem.stat(kept)
            yield* fileSystem.copyFile(kept, index).pipe(Effect.orDie)
            const at = Option.getOrElse(info.mtime, () => new Date(0))
            yield* fileSystem.utimes(index, at, at)
          }
          const env = { GIT_INDEX_FILE: index }
          yield* custodyGit(context.custody, {
            args: ["--work-tree", dir, "add", "--all", "--", "."],
            cwd: dir,
            env,
          })
          return yield* custodyGit(context.custody, {
            args: ["write-tree"],
            env,
          })
        }),
      )
      return { head, tree }
    }),
  prepareMerge: mergeChangesOnto,
  materialize: (context, input) =>
    input.paths?.length === 0
      ? Effect.void
      : inScratch(context, "materialize", (folder) =>
          Effect.gen(function* () {
            const env = { GIT_INDEX_FILE: `${folder}/index` }
            yield* custodyGit(context.custody, {
              args: ["read-tree", input.commit],
              env,
            })
            yield* custodyGit(context.custody, {
              args: [
                "--work-tree",
                input.dir,
                "checkout-index",
                "--force",
                ...(input.paths === null ? ["--all"] : ["-z", "--stdin"]),
              ],
              cwd: input.dir,
              env,
              timeoutMs: null,
              stdin:
                input.paths === null
                  ? undefined
                  : input.paths.map((entry) => `${entry}\0`).join(""),
            })
          }),
        ),
  changes: (context, input) =>
    diffTrees(context.custody, input.from, input.to, input.paths),
} satisfies Pick<
  FolderAdapter,
  | "checkout"
  | "widen"
  | "release"
  | "seal"
  | "prepareMerge"
  | "materialize"
  | "changes"
>
