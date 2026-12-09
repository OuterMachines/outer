import type { AdapterContext, FolderAdapter, Published } from "#holo/adapter"
import {
  fetchCommits,
  keepCommit,
  mirrorInto,
  refuse,
} from "#holo/adapters/custody"
import { folderStateCommit, planPublish } from "#holo/adapters/folder-state"
import { writeOnDisk } from "#holo/adapters/on-disk"
import { worktreeAdapter } from "#holo/adapters/worktree"
import {
  custodyGit,
  identityEnv,
  personGit,
  personGitExit,
  ZERO_OBJECT,
} from "#holo/git"
import { Effect, FileSystem, Path } from "effect"

const short = (commit: string) => commit.slice(0, 12)

const gitPlaces = (root: string) =>
  personGit(root, {
    args: [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--git-path",
      "index",
    ],
  }).pipe(
    Effect.map((text) => {
      const [common = "", index = ""] = text.split("\n")
      return { common, index }
    }),
  )

export const checkedOutLine = (root: string) =>
  personGitExit(root, {
    args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
  }).pipe(
    Effect.map((output) =>
      output.exitCode === 0
        ? new TextDecoder().decode(output.stdout).trim()
        : null,
    ),
  )

export const headCommit = (root: string) =>
  personGitExit(root, {
    args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
  }).pipe(
    Effect.map((output) =>
      output.exitCode === 0
        ? new TextDecoder().decode(output.stdout).trim()
        : null,
    ),
  )

const lineTip = (root: string, line: string) =>
  personGitExit(root, {
    args: ["rev-parse", "--verify", "--quiet", `refs/heads/${line}^{commit}`],
  }).pipe(
    Effect.map((output) =>
      output.exitCode === 0
        ? new TextDecoder().decode(output.stdout).trim()
        : null,
    ),
  )

const bringIntoFolder = (
  context: AdapterContext,
  input: { readonly into: string; readonly commit: string },
) =>
  Effect.gen(function* () {
    const ref = `refs/holo/landing/${input.commit}`
    yield* custodyGit(context.custody, {
      args: ["update-ref", ref, input.commit],
    })
    yield* personGit(input.into, {
      args: [
        "-c",
        "transfer.fsckObjects=true",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        context.custody,
        ref,
      ],
    })
    yield* custodyGit(context.custody, {
      args: ["update-ref", "-d", ref],
    }).pipe(Effect.ignore)
  })

const stagedAmong = (
  root: string,
  expected: string,
  paths: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const staged = new Set<string>()
    for (let at = 0; at < paths.length; at += 400) {
      const text = yield* personGit(root, {
        args: [
          "diff-index",
          "--cached",
          "--name-only",
          "-z",
          expected,
          "--",
          ...paths.slice(at, at + 400),
        ],
      })
      for (const path of text.split("\0")) if (path !== "") staged.add(path)
    }
    return staged
  })

const updateIndex = (
  root: string,
  entries: ReadonlyArray<{
    readonly path: string
    readonly mode: string | null
    readonly object: string | null
  }>,
) =>
  Effect.gen(function* () {
    const stdin = entries
      .map((entry) =>
        entry.mode === null || entry.object === null
          ? `0 ${ZERO_OBJECT}\t${entry.path}\0`
          : `${entry.mode} ${entry.object}\t${entry.path}\0`,
      )
      .join("")
    for (let attempt = 0; ; attempt += 1) {
      const output = yield* personGitExit(root, {
        args: ["update-index", "-z", "--index-info"],
        stdin,
      })
      if (output.exitCode === 0) return true
      if (attempt >= 10) return false
      yield* Effect.sleep("200 millis")
    }
  })

const FOLDER_STATE_MESSAGE =
  "holo: the folder as it was, with uncommitted edits"
const FOLDER_STATE_INDEX = "folder-state.index"

export const gitAdapter: FolderAdapter = {
  ...worktreeAdapter,
  kind: "git",
  title: "Git",
  words: { message: "message", line: "branch" },
  detect: (dir) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const output = yield* personGitExit(dir, {
        args: ["rev-parse", "--show-toplevel"],
      })
      if (output.exitCode !== 0) return null
      const root = new TextDecoder().decode(output.stdout).trim()
      if (yield* fileSystem.exists(path.join(root, ".jj"))) return null
      return {
        root: yield* fileSystem.realPath(root).pipe(Effect.orDie),
        kind: "git" as const,
      }
    }),
  attach: (context) =>
    Effect.gen(function* () {
      const places = yield* gitPlaces(context.root)
      yield* mirrorInto(context.custody, places.common)
      return { line: yield* checkedOutLine(context.root) }
    }),
  capture: (context) =>
    Effect.gen(function* () {
      const commit = yield* headCommit(context.root)
      if (commit === null)
        return yield* refuse(
          `${context.root} has no commit yet: make one first, and holo branches from it.`,
        )
      const line = yield* checkedOutLine(context.root)
      const places = yield* gitPlaces(context.root)
      yield* fetchCommits(context.custody, places.common, [commit])
      yield* keepCommit(context.custody, commit)
      const path = yield* Path.Path
      const folder =
        (yield* folderStateCommit({
          folder: context.root,
          custody: context.custody,
          scratch: context.scratch,
          keptIndex: path.join(context.custody, FOLDER_STATE_INDEX),
          commit,
          recorded: undefined,
          checkedOut: commit,
          message: FOLDER_STATE_MESSAGE,
          identity: Effect.succeed(identityEnv(context.identity)),
          anchor: (made) => `refs/holo/kept/${made}`,
        })) ?? commit
      return { commit, folder, line }
    }),
  publish: (context, input) =>
    Effect.gen(function* () {
      const now = yield* headCommit(context.root)
      if (now !== input.expected)
        return { kind: "moved", now: now ?? "" } satisfies Published
      const plan = yield* planPublish(context, {
        folder: context.root,
        expected: input.expected,
        next: input.next,
      })
      const staged = yield* stagedAmong(
        context.root,
        input.expected,
        plan.index.map((entry) => entry.path),
      )
      const clashes = [
        ...plan.clashes,
        ...[...staged].map((path) => ({
          path,
          reason: "you staged a change there that is not committed",
        })),
      ]
      if (clashes.length > 0)
        return { kind: "clash", paths: clashes } satisfies Published
      if (input.dryRun) return { kind: "clean" } satisfies Published
      yield* bringIntoFolder(context, {
        into: context.root,
        commit: input.next,
      })
      const fresh = yield* planPublish(context, {
        folder: context.root,
        expected: input.expected,
        next: input.next,
      })
      if (fresh.clashes.length > 0)
        return { kind: "clash", paths: fresh.clashes } satisfies Published
      const line = yield* checkedOutLine(context.root)
      const moved = yield* personGitExit(context.root, {
        args:
          line === null
            ? [
                "update-ref",
                "--no-deref",
                "-m",
                "holo: merge",
                "HEAD",
                input.next,
                input.expected,
              ]
            : [
                "update-ref",
                "-m",
                "holo: merge",
                `refs/heads/${line}`,
                input.next,
                input.expected,
              ],
      })
      if (moved.exitCode !== 0)
        return {
          kind: "moved",
          now: (yield* headCommit(context.root)) ?? "",
        } satisfies Published
      for (const write of fresh.writes)
        yield* writeOnDisk(context.root, write.path, write.state)
      const indexed = yield* updateIndex(context.root, fresh.index)
      const where =
        line === null
          ? `The checkout in ${context.root} was at that commit with no branch, and moved to it`
          : `They landed on the ${line} branch. ${line} moved from ${short(input.expected)} to it, and the checkout of it in ${context.root} moved with it`
      const kept =
        fresh.kept.length === 0
          ? ", keeping uncommitted edits there as they were."
          : `, keeping uncommitted edits there; ${fresh.kept.join(", ")} held both your edit and the merge.`
      const index = indexed
        ? ""
        : " Its index was locked by another program, so `git status` shows the merged files as changed until you run `git reset`."
      return {
        kind: "published",
        said: `${where}${kept}${index}`,
        kept: fresh.kept,
      } satisfies Published
    }),
  advance: (context, input) =>
    Effect.gen(function* () {
      const tip = yield* lineTip(context.root, input.line)
      if (tip === input.next) return "already" as const
      if (tip !== null && tip !== input.expected) return "moved" as const
      const worktrees = yield* personGit(context.root, {
        args: ["worktree", "list", "--porcelain", "-z"],
      })
      if (worktrees.split("\0").includes(`branch refs/heads/${input.line}`))
        return "checked_out" as const
      yield* bringIntoFolder(context, {
        into: context.root,
        commit: input.next,
      })
      const moved = yield* personGitExit(context.root, {
        args: [
          "update-ref",
          "-m",
          "holo: merge",
          `refs/heads/${input.line}`,
          input.next,
          tip === null ? ZERO_OBJECT : input.expected,
        ],
      })
      return moved.exitCode === 0 ? ("advanced" as const) : ("moved" as const)
    }),
  lines: {
    tip: (context, name) =>
      Effect.gen(function* () {
        const tip = yield* lineTip(context.root, name)
        if (tip === null) return null
        const places = yield* gitPlaces(context.root)
        yield* fetchCommits(context.custody, places.common, [tip])
        return tip
      }),
  },
}
