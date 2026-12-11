import { FILE_MODE, readOnDisk, writeOnDisk } from "#holo/adapters/on-disk"
import { type Core, repositoryOf } from "#holo/core/core"
import { refreshHead } from "#holo/core/repositories"
import { cleanPath, covers, refused, underPath } from "#holo/core/rules"
import { readPath } from "#holo/core/view"
import { personGitExit } from "#holo/git"
import type { Branch } from "#holo/store/store"
import { Effect, FileSystem, Path } from "effect"

type Written = {
  readonly path: string
  readonly where: "checkout" | "held"
  readonly bytes: number
}

const ignoredInFolder = (root: string, path: string) =>
  personGitExit(root, {
    args: ["check-ignore", "-q", "--no-index", "--", path],
  }).pipe(
    Effect.map((output) => output.exitCode === 0),
    Effect.orElseSucceed(() => false),
  )

export const writeFile = (
  core: Core,
  input: {
    readonly branch: Branch
    readonly path: string
    readonly bytes: Uint8Array
    readonly mode?: string | undefined
    readonly basis?: string | undefined
  },
) =>
  core.locked(
    input.branch.repository,
    Effect.gen(function* () {
      const path = yield* cleanPath(input.path)
      if (path === "")
        return yield* refused(
          "path",
          "Name the file to write, such as src/app.ts.",
        )
      const branch = input.branch
      const repository = yield* repositoryOf(core, branch.repository)
      if (branch.checkout !== null && covers(branch.checkout, path)) {
        const disk = yield* readOnDisk(branch.checkout.dir, path)
        yield* writeOnDisk(branch.checkout.dir, path, {
          mode: input.mode ?? disk?.mode ?? FILE_MODE,
          bytes: input.bytes,
        })
        return {
          path,
          where: "checkout",
          bytes: input.bytes.length,
        } satisfies Written
      }
      if (yield* ignoredInFolder(repository.path, path))
        return yield* refused(
          "ignored",
          `${path} is ignored by the repository, so a change to it could never merge and no command would see it: check out the folder that holds it and write it there.`,
        )
      const held = (yield* core.store.heldOf(branch.id)).find(
        (row) => row.path === path,
      )
      const head = yield* refreshHead(core, repository)
      const shown = yield* readPath(core, {
        repository,
        branch: null,
        path,
        origin: true,
      })
      if (shown.kind === "folder")
        return yield* refused("path", `${path} is a folder, not a file.`)
      const basis =
        input.basis ??
        held?.basis ??
        (yield* core.store.readAt(branch.id, path)) ??
        head.id
      yield* core.store.putHeld({
        branch: branch.id,
        path,
        kind: "file",
        address: yield* core.store.putContent(input.bytes),
        mode:
          input.mode ??
          held?.mode ??
          (shown.kind === "file" ? shown.mode : FILE_MODE),
        basis,
      })
      return {
        path,
        where: "held",
        bytes: input.bytes.length,
      } satisfies Written
    }),
  )

const occurrences = (text: string, find: string) => {
  let count = 0
  for (
    let at = text.indexOf(find);
    at >= 0;
    at = text.indexOf(find, at + find.length)
  )
    count += 1
  return count
}

export const editFile = (
  core: Core,
  input: {
    readonly branch: Branch
    readonly path: string
    readonly old: string
    readonly new: string
    readonly all: boolean
  },
) =>
  core.locked(
    input.branch.repository,
    Effect.gen(function* () {
      const repository = yield* repositoryOf(core, input.branch.repository)
      const shown = yield* readPath(core, {
        repository,
        branch: input.branch,
        path: input.path,
        origin: false,
      })
      if (shown.kind !== "file")
        return yield* refused(
          "missing",
          `${input.path} does not exist on this branch, so there is nothing to edit; write it instead.`,
        )
      const text = new TextDecoder().decode(shown.bytes)
      const count = occurrences(text, input.old)
      if (count === 0)
        return yield* refused(
          "no_match",
          `old was not found in ${input.path}; read it again and copy the text exactly, whitespace included.`,
        )
      if (count > 1 && !input.all)
        return yield* refused(
          "many_matches",
          `old matches ${String(count)} times in ${input.path}: give more of the text around it, or all: true to replace every match.`,
        )
      const next = input.all
        ? text.split(input.old).join(input.new)
        : text.replace(input.old, () => input.new)
      const written = yield* writeFile(core, {
        branch: input.branch,
        path: input.path,
        bytes: new TextEncoder().encode(next),
        mode: shown.mode,
        basis: shown.shows === "working_copy" ? undefined : shown.basis,
      })
      return { ...written, replaced: input.all ? count : 1 }
    }),
  )

export const removePath = (
  core: Core,
  input: { readonly branch: Branch; readonly path: string },
) =>
  core.locked(
    input.branch.repository,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const pathService = yield* Path.Path
      const path = yield* cleanPath(input.path)
      if (path === "")
        return yield* refused("path", "Name the file or folder to remove.")
      const branch = input.branch
      const repository = yield* repositoryOf(core, branch.repository)
      if (branch.checkout !== null && covers(branch.checkout, path)) {
        const at = pathService.join(branch.checkout.dir, path)
        if (!(yield* fileSystem.exists(at)))
          return yield* refused(
            "missing",
            `${path} does not exist in your checkout.`,
          )
        yield* fileSystem.remove(at, { recursive: true }).pipe(Effect.orDie)
        return { path, where: "checkout" as const }
      }
      const shown = yield* readPath(core, {
        repository,
        branch,
        path,
        origin: false,
      })
      if (shown.kind === "missing")
        return yield* refused(
          "missing",
          `${path} does not exist on this branch.`,
        )
      for (const row of yield* core.store.heldOf(branch.id))
        if (underPath(row.path, path))
          yield* core.store.removeHeld(branch.id, row.path)
      const atHead = yield* readPath(core, {
        repository,
        branch: null,
        path,
        origin: true,
      })
      if (atHead.kind !== "missing") {
        const head = yield* refreshHead(core, repository)
        yield* core.store.putHeld({
          branch: branch.id,
          path,
          kind: "gone",
          address: null,
          mode: null,
          basis: (yield* core.store.readAt(branch.id, path)) ?? head.id,
        })
      }
      return { path, where: "held" as const }
    }),
  )
