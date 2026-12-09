import type { AdapterContext, FolderAdapter, Published } from "#holo/adapter"
import {
  fetchCommits,
  keepCommit,
  mirrorInto,
  refuse,
} from "#holo/adapters/custody"
import { planPublish } from "#holo/adapters/folder-state"
import { writeOnDisk } from "#holo/adapters/on-disk"
import { worktreeAdapter } from "#holo/adapters/worktree"
import { type CommandFailed, runText, spawnCommand } from "#holo/command"
import { custodyGit, personScope, treeOf, versionAtLeast } from "#holo/git"
import { Effect, FileSystem, Path } from "effect"

const jj = (root: string, args: ReadonlyArray<string>) =>
  runText({
    cmd: ["jj", "--color", "never", "--no-pager", "-R", root, ...args],
    cwd: root,
    ...personScope(),
  })

export const jjVersionAtLeast = (major: number, minor: number) =>
  runText({ cmd: ["jj", "--version"], ...personScope() }).pipe(
    Effect.map((text) => versionAtLeast(text, major, minor)),
    Effect.orElseSucceed(() => false),
  )

const jjExit = (root: string, args: ReadonlyArray<string>) =>
  spawnCommand({
    cmd: ["jj", "--color", "never", "--no-pager", "-R", root, ...args],
    cwd: root,
    ...personScope(),
  })

const jjGitDir = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const repoPointer = path.join(root, ".jj", "repo")
    const info = yield* fileSystem.stat(repoPointer).pipe(Effect.orDie)
    const repo =
      info.type === "File"
        ? path.resolve(
            path.join(root, ".jj"),
            (yield* fileSystem
              .readFileString(repoPointer)
              .pipe(Effect.orDie)).trim(),
          )
        : repoPointer
    const store = path.join(repo, "store")
    const target = yield* fileSystem
      .readFileString(path.join(store, "git_target"))
      .pipe(Effect.orElseSucceed(() => null))
    if (target === null)
      return yield* refuse(
        `${root} is a Jujutsu repository without a Git store, which holo does not support.`,
      )
    return path.resolve(store, target.trim())
  })

const workingCopy = (root: string) =>
  Effect.gen(function* () {
    const text = yield* jj(root, [
      "log",
      "--no-graph",
      "-r",
      "@",
      "-T",
      'commit_id ++ " " ++ parents.map(|c| c.commit_id()).join(",")',
    ])
    const [working = "", parents = ""] = text.trim().split(" ")
    const parentList = parents.split(",").filter((parent) => parent !== "")
    if (parentList.length !== 1)
      return yield* refuse(
        `${root}'s working copy has ${String(parentList.length)} parents; holo needs it to sit on one commit.`,
      )
    return { working, parent: parentList[0] ?? "" }
  })

const bookmarkTip = (root: string, name: string) =>
  jjExit(root, [
    "log",
    "--ignore-working-copy",
    "--no-graph",
    "-r",
    `bookmarks(exact:${JSON.stringify(name)})`,
    "-T",
    'commit_id ++ "\\n"',
  ]).pipe(
    Effect.map((output) => {
      if (output.exitCode !== 0) return null
      const lines = new TextDecoder()
        .decode(output.stdout)
        .split("\n")
        .filter((line) => line !== "")
      return lines.length === 1 ? (lines[0] ?? null) : null
    }),
  )

const importCommit = (
  context: AdapterContext,
  input: { readonly commit: string },
  then: (named: string) => Effect.Effect<void, CommandFailed>,
) =>
  Effect.gen(function* () {
    const gitDir = yield* jjGitDir(context.root)
    const ref = `refs/holo/landing/${input.commit}`
    const named = `holo-landing-${input.commit.slice(0, 12)}`
    yield* custodyGit(context.custody, {
      args: ["update-ref", ref, input.commit],
    })
    yield* runText({
      cmd: [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "transfer.fsckObjects=true",
        "--git-dir",
        gitDir,
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        context.custody,
        `+${ref}:refs/heads/${named}`,
      ],
      ...personScope(),
    })
    yield* custodyGit(context.custody, { args: ["update-ref", "-d", ref] })
    yield* jj(context.root, ["git", "import"])
    yield* Effect.ensuring(
      then(named),
      jj(context.root, ["bookmark", "forget", named]).pipe(
        Effect.andThen(jj(context.root, ["git", "export"])),
        Effect.ignore,
      ),
    )
  })

export const jujutsuAdapter: FolderAdapter = {
  ...worktreeAdapter,
  kind: "jujutsu",
  title: "Jujutsu",
  words: { message: "message", line: "bookmark" },
  detect: (dir) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const output = yield* spawnCommand({
        cmd: ["jj", "--ignore-working-copy", "root"],
        cwd: dir,
        ...personScope(),
      }).pipe(Effect.orElseSucceed(() => null))
      if (output === null || output.exitCode !== 0) return null
      const root = new TextDecoder().decode(output.stdout).trim()
      return {
        root: yield* fileSystem.realPath(root).pipe(Effect.orDie),
        kind: "jujutsu" as const,
      }
    }),
  attach: (context) =>
    Effect.gen(function* () {
      yield* mirrorInto(context.custody, yield* jjGitDir(context.root))
      return { line: null }
    }),
  capture: (context) =>
    Effect.gen(function* () {
      const copy = yield* workingCopy(context.root)
      yield* fetchCommits(context.custody, yield* jjGitDir(context.root), [
        copy.parent,
        copy.working,
      ])
      yield* keepCommit(context.custody, copy.parent)
      yield* keepCommit(context.custody, copy.working)
      const same =
        (yield* treeOf(context.custody, copy.parent)) ===
        (yield* treeOf(context.custody, copy.working))
      return {
        commit: copy.parent,
        folder: same ? copy.parent : copy.working,
        line: null,
      }
    }),
  publish: (context, input) =>
    Effect.gen(function* () {
      const copy = yield* workingCopy(context.root)
      if (copy.parent !== input.expected)
        return { kind: "moved", now: copy.parent } satisfies Published
      const plan = yield* planPublish(context, {
        folder: context.root,
        expected: input.expected,
        next: input.next,
      })
      if (plan.clashes.length > 0)
        return { kind: "clash", paths: plan.clashes } satisfies Published
      if (input.dryRun) return { kind: "clean" } satisfies Published
      yield* importCommit(context, { commit: input.next }, () =>
        jj(context.root, ["rebase", "-r", "@", "-d", input.next]).pipe(
          Effect.asVoid,
        ),
      )
      const kept = new Set(plan.kept)
      const settled = plan.writes.filter((write) => kept.has(write.path))
      for (const write of settled)
        yield* writeOnDisk(context.root, write.path, write.state)
      if (settled.length > 0) yield* jj(context.root, ["status"])
      const nearest = yield* jjExit(context.root, [
        "log",
        "--ignore-working-copy",
        "--no-graph",
        "-r",
        `heads(::${input.next} & bookmarks())`,
        "-T",
        'bookmarks.join(",") ++ " " ++ commit_id.short(12) ++ "\\n"',
      ]).pipe(
        Effect.map((output) =>
          output.exitCode === 0
            ? (
                new TextDecoder().decode(output.stdout).split("\n")[0] ?? ""
              ).trim()
            : "",
        ),
      )
      const [names = "", at = ""] = nearest.split(" ")
      const bookmark =
        names === ""
          ? ""
          : ` The nearest bookmark below it is ${names} at ${at}; \`jj bookmark set ${names.split(",")[0] ?? ""} -r ${input.next.slice(0, 12)}\` moves it.`
      return {
        kind: "published",
        said: `In ${context.root} it sits under your working copy, which moved onto it keeping its edits. No bookmark moved, as jj leaves bookmarks where they are.${bookmark}`,
        kept: plan.kept,
      } satisfies Published
    }),
  advance: (context, input) =>
    Effect.gen(function* () {
      const tip = yield* bookmarkTip(context.root, input.line)
      if (tip === input.next) return "already" as const
      if (tip !== null && tip !== input.expected) return "moved" as const
      yield* importCommit(context, { commit: input.next }, () =>
        jj(context.root, [
          "bookmark",
          "set",
          input.line,
          "--allow-backwards",
          "-r",
          input.next,
        ]).pipe(Effect.asVoid),
      )
      return "advanced" as const
    }),
  lines: {
    tip: (context, name) =>
      Effect.gen(function* () {
        const tip = yield* bookmarkTip(context.root, name)
        if (tip === null) return null
        yield* fetchCommits(context.custody, yield* jjGitDir(context.root), [
          tip,
        ])
        return tip
      }),
  },
}
