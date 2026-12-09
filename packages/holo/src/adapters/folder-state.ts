import type { AdapterContext } from "#holo/adapter"
import { mergeBytes } from "#holo/adapters/merge-files"
import {
  FILE_MODE,
  type OnDisk,
  inTheWay,
  readOnDisk,
  sameDisk,
} from "#holo/adapters/on-disk"
import { runText } from "#holo/command"
import {
  custodyGit,
  diffTrees,
  personGit,
  personGitExit,
  personScope,
  plainGit,
  readBlobs,
  treeOf,
} from "#holo/git"
import { Effect, FileSystem, Option, Path } from "effect"
import * as Semaphore from "effect/Semaphore"

type PublishPlan = {
  readonly writes: ReadonlyArray<{
    readonly path: string
    readonly state: OnDisk | null
  }>
  readonly index: ReadonlyArray<{
    readonly path: string
    readonly mode: string | null
    readonly object: string | null
  }>
  readonly kept: ReadonlyArray<string>
  readonly clashes: ReadonlyArray<{
    readonly path: string
    readonly reason: string
  }>
}

export const planPublish = (
  context: AdapterContext,
  input: {
    readonly folder: string
    readonly expected: string
    readonly next: string
  },
) =>
  Effect.gen(function* () {
    const entries = yield* diffTrees(
      context.custody,
      input.expected,
      input.next,
    )
    const writes: Array<{ path: string; state: OnDisk | null }> = []
    const index: Array<{
      path: string
      mode: string | null
      object: string | null
    }> = []
    const kept: Array<string> = []
    const clashes: Array<{ path: string; reason: string }> = []
    const blobs = yield* readBlobs(
      context.custody,
      entries.flatMap((entry) => [
        ...(entry.status === "A" ? [] : [entry.oldObject]),
        ...(entry.status === "D" ? [] : [entry.newObject]),
      ]),
    )
    const blobOf = (object: string) => {
      const found = blobs.get(object)
      if (found === undefined)
        throw new Error(
          `holo's copy of ${input.folder} has no object ${object}.`,
        )
      return found
    }
    for (const entry of entries) {
      const before: OnDisk | null =
        entry.status === "A"
          ? null
          : { mode: entry.oldMode, bytes: blobOf(entry.oldObject) }
      const after: OnDisk | null =
        entry.status === "D"
          ? null
          : { mode: entry.newMode, bytes: blobOf(entry.newObject) }
      const blocked = yield* inTheWay(input.folder, entry.path)
      if (blocked !== null) {
        clashes.push({ path: entry.path, reason: blocked })
        continue
      }
      index.push({
        path: entry.path,
        mode: after === null ? null : entry.newMode,
        object: after === null ? null : entry.newObject,
      })
      const disk = yield* readOnDisk(input.folder, entry.path)
      if (sameDisk(disk, before)) {
        writes.push({ path: entry.path, state: after })
        continue
      }
      if (sameDisk(disk, after)) continue
      const merged = mergeBytes({
        path: entry.path,
        base: before?.bytes ?? null,
        ours: disk?.bytes ?? null,
        theirs: after?.bytes ?? null,
      })
      if (merged.kind === "clash") {
        clashes.push({
          path: entry.path,
          reason: `your uncommitted edit there clashes with it (${merged.reason})`,
        })
        continue
      }
      kept.push(entry.path)
      writes.push({
        path: entry.path,
        state:
          merged.bytes === null
            ? null
            : {
                mode: after?.mode ?? disk?.mode ?? FILE_MODE,
                bytes: merged.bytes,
              },
      })
    }
    return { writes, index, kept, clashes } satisfies PublishPlan
  })

const FOLDER_STATUS_ARGS = [
  "status",
  "--porcelain",
  "--untracked-files=normal",
] as const
const KEPT_INDEX_WHOLE = ["-c", "core.splitIndex=false"] as const
const LOOSE_REF_FORMAT = ["-c", "init.defaultRefFormat=files"] as const

const keptIndexTurns = new Map<
  string,
  { readonly turn: Semaphore.Semaphore; holders: number }
>()

export const inKeptIndexTurn = <A, E, R>(
  keptIndex: string,
  use: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const held = keptIndexTurns.get(keptIndex) ?? {
        turn: Semaphore.makeUnsafe(1),
        holders: 0,
      }
      held.holders += 1
      keptIndexTurns.set(keptIndex, held)
      return held
    }),
    (held) => held.turn.withPermits(1)(use),
    (held) =>
      Effect.sync(() => {
        held.holders -= 1
        if (held.holders === 0) keptIndexTurns.delete(keptIndex)
      }),
  )

const keptIndexCommit = (keptIndex: string) => `${keptIndex}.commit`

export const forgetKeptIndex = (keptIndex: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    yield* fileSystem
      .remove(keptIndexCommit(keptIndex), { force: true })
      .pipe(
        Effect.andThen(fileSystem.remove(keptIndex, { force: true })),
        Effect.ignore,
      )
  })

export const refreshedKeptIndex = (input: {
  readonly folder: string
  readonly keptIndex: string
  readonly commit: string
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const env = { GIT_INDEX_FILE: input.keptIndex }
    const readFor = yield* fileSystem
      .readFileString(keptIndexCommit(input.keptIndex))
      .pipe(Effect.option)
    if (!Option.contains(readFor, input.commit)) {
      yield* fileSystem.remove(keptIndexCommit(input.keptIndex), {
        force: true,
      })
      if (!(yield* fileSystem.exists(input.keptIndex))) {
        const personIndex = yield* personGit(input.folder, {
          args: ["rev-parse", "--path-format=absolute", "--git-path", "index"],
        })
        if (yield* fileSystem.exists(personIndex))
          yield* fileSystem.copyFile(personIndex, input.keptIndex)
      }
      yield* personGit(input.folder, {
        env,
        args: [...KEPT_INDEX_WHOLE, "read-tree", "-m", input.commit],
      })
      yield* fileSystem.writeFileString(
        keptIndexCommit(input.keptIndex),
        input.commit,
      )
    }
    yield* personGit(input.folder, {
      env,
      args: [...KEPT_INDEX_WHOLE, "update-index", "-q", "--refresh"],
    })
    return env
  })

const folderShowsCommit = (input: {
  readonly folder: string
  readonly keptIndex: string
  readonly commit: string
}) =>
  inKeptIndexTurn(
    input.keptIndex,
    refreshedKeptIndex(input).pipe(
      Effect.flatMap((env) =>
        personGit(input.folder, {
          env,
          args: [...KEPT_INDEX_WHOLE, ...FOLDER_STATUS_ARGS],
        }),
      ),
      Effect.map((status) => status === ""),
      Effect.catch(() =>
        forgetKeptIndex(input.keptIndex).pipe(
          Effect.andThen(
            personGit(input.folder, {
              args: ["--no-optional-locks", ...FOLDER_STATUS_ARGS],
            }),
          ),
          Effect.map((status) => status === ""),
        ),
      ),
    ),
  )

const headOf = (folder: string) =>
  personGitExit(folder, {
    args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
  }).pipe(
    Effect.map((output) =>
      output.exitCode === 0
        ? new TextDecoder().decode(output.stdout).trim()
        : null,
    ),
  )

export type FolderStateInput<E, R> = {
  readonly folder: string
  readonly custody: string
  readonly scratch: string
  readonly keptIndex: string
  readonly commit: string
  readonly recorded: string | undefined
  readonly checkedOut: string | undefined
  readonly message: string
  readonly identity: Effect.Effect<Readonly<Record<string, string>>, E, R>
  readonly anchor: (made: string) => string
}

export const folderStateCommit = <E, R>(input: FolderStateInput<E, R>) =>
  Effect.gen(function* () {
    const checkedOut = input.checkedOut ?? (yield* headOf(input.folder))
    if (
      checkedOut === input.commit &&
      (yield* folderShowsCommit({
        folder: input.folder,
        keptIndex: input.keptIndex,
        commit: input.commit,
      }))
    )
      return undefined
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const [common = "", personIndex = ""] = (yield* personGit(input.folder, {
      args: [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
        "--git-path",
        "index",
      ],
    })).split("\n")
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const scratch = yield* fileSystem.makeTempDirectoryScoped({
          directory: input.scratch,
          prefix: "folder-state-",
        })
        const gitDir = path.join(scratch, "git")
        yield* plainGit({
          args: [...LOOSE_REF_FORMAT, "init", "--quiet", "--bare", gitDir],
        })
        yield* fileSystem.writeFileString(
          path.join(gitDir, "objects", "info", "alternates"),
          `${path.join(common, "objects")}\n${yield* fileSystem.realPath(path.join(input.custody, "objects"))}\n`,
        )
        const excluded = path.join(common, "info", "exclude")
        if (yield* fileSystem.exists(excluded))
          yield* fileSystem.copyFile(
            excluded,
            path.join(gitDir, "info", "exclude"),
          )
        const index = path.join(scratch, "index")
        if (yield* fileSystem.exists(personIndex))
          yield* fileSystem.copyFile(personIndex, index)
        const inFolder = (args: ReadonlyArray<string>) =>
          runText({
            cmd: [
              "git",
              "-c",
              "core.hooksPath=/dev/null",
              "-c",
              "core.fsmonitor=false",
              "--git-dir",
              gitDir,
              "--work-tree",
              input.folder,
              ...args,
            ],
            cwd: input.folder,
            ...personScope({ GIT_INDEX_FILE: index }),
          })
        yield* inFolder(["add", "--all"])
        const tree = yield* inFolder(["write-tree"])
        if (tree === (yield* treeOf(input.custody, input.commit)))
          return undefined
        if (
          input.recorded !== undefined &&
          tree === (yield* treeOf(input.custody, input.recorded))
        )
          return input.recorded
        const commit = yield* custodyGit(gitDir, {
          env: yield* input.identity,
          args: ["commit-tree", tree, "-p", input.commit, "-m", input.message],
        })
        yield* custodyGit(gitDir, {
          args: ["update-ref", "refs/folder", commit],
        })
        yield* custodyGit(input.custody, {
          timeoutMs: null,
          args: [
            "fetch",
            "--no-tags",
            "--no-write-fetch-head",
            gitDir,
            `+refs/folder:${input.anchor(commit)}`,
          ],
        })
        return commit
      }),
    )
  })
