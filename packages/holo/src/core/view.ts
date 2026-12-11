import { readOnDisk } from "#holo/adapters/on-disk"
import { type Core, versionOf } from "#holo/core/core"
import { refreshHead } from "#holo/core/repositories"
import { cleanPath, covers, underPath } from "#holo/core/rules"
import { heldInside, layerOf, layerStateAt } from "#holo/layers"
import { custodyScope, custodyGit, parseLsTree } from "#holo/git"
import { worktreeGitDir } from "#holo/adapters/worktree"
import { spawnCommand } from "#holo/command"
import type { Branch, Held, Repository, Version } from "#holo/store/store"
import { Effect, FileSystem, Path } from "effect"

export type Shows = "working_copy" | "folder_with_changes" | "folder"

type ReadAnswer =
  | {
      readonly kind: "file"
      readonly shows: Shows
      readonly version: Version
      readonly bytes: Uint8Array
      readonly mode: string
      readonly basis: string
    }
  | {
      readonly kind: "folder"
      readonly shows: Shows
      readonly version: Version
      readonly entries: ReadonlyArray<string>
    }
  | {
      readonly kind: "missing"
      readonly shows: Shows
      readonly version: Version
    }

const changesOf = (held: ReadonlyArray<Held>) =>
  layerOf(held.filter((row) => row.kind !== "disk"))

const folderRead = (
  core: Core,
  repository: Repository,
  version: Version,
  path: string,
) =>
  Effect.gen(function* () {
    const found = yield* core
      .reader(repository)
      .read(`${version.folder}:${path}`)
    if (found.kind === "missing")
      return { kind: "missing", shows: "folder", version } satisfies ReadAnswer
    if (found.type === "tree") {
      const entries = yield* custodyGit(repository.custody, {
        args: ["ls-tree", "-z", `${version.folder}:${path}`],
      }).pipe(Effect.map(parseLsTree))
      return {
        kind: "folder",
        shows: "folder",
        version,
        entries: entries.map((entry) =>
          entry.type === "tree" ? `${entry.path}/` : entry.path,
        ),
      } satisfies ReadAnswer
    }
    const mode = yield* custodyGit(repository.custody, {
      args: ["ls-tree", "-z", version.folder, "--", path],
    }).pipe(Effect.map((text) => parseLsTree(text)[0]?.mode ?? "100644"))
    return {
      kind: "file",
      shows: "folder",
      version,
      bytes: found.bytes,
      mode,
      basis: version.id,
    } satisfies ReadAnswer
  })

export const readPath = (
  core: Core,
  input: {
    readonly repository: Repository
    readonly branch: Branch | null
    readonly path: string
    readonly origin: boolean
  },
) =>
  Effect.gen(function* () {
    const path = yield* cleanPath(input.path)
    const version = yield* refreshHead(core, input.repository)
    const branch = input.branch
    if (branch !== null && !input.origin) {
      if (
        branch.checkout !== null &&
        covers(branch.checkout, path) &&
        path !== ""
      ) {
        const disk = yield* readOnDisk(branch.checkout.dir, path)
        const baseVersion = yield* versionOf(core, branch.base)
        if (disk !== null)
          return {
            kind: "file",
            shows: "working_copy",
            version: baseVersion,
            bytes: disk.bytes,
            mode: disk.mode,
            basis: branch.base,
          } satisfies ReadAnswer
        const fileSystem = yield* FileSystem.FileSystem
        const pathService = yield* Path.Path
        const onDisk = yield* fileSystem
          .stat(pathService.join(branch.checkout.dir, path))
          .pipe(Effect.orElseSucceed(() => null))
        if (onDisk === null) {
          const folderCovered =
            branch.checkout.folders === "all" ||
            branch.checkout.folders.some((folder) => underPath(path, folder))
          if (
            folderCovered ||
            (yield* folderRead(core, input.repository, version, path)).kind !==
              "folder"
          )
            return {
              kind: "missing",
              shows: "working_copy",
              version: baseVersion,
            } satisfies ReadAnswer
        }
      }
      const held = yield* core.store.heldOf(branch.id)
      const layer = changesOf(held)
      const state = layerStateAt(layer, path)
      if (state.kind === "file" && state.held.address !== null)
        return {
          kind: "file",
          shows: "folder_with_changes",
          version,
          bytes: yield* core.store.content(state.held.address),
          mode: state.held.mode ?? "100644",
          basis: state.held.basis,
        } satisfies ReadAnswer
      if (state.kind === "gone")
        return {
          kind: "missing",
          shows: "folder_with_changes",
          version,
        } satisfies ReadAnswer
      const shown = yield* folderRead(core, input.repository, version, path)
      if (shown.kind === "file")
        yield* core.store.noteRead({
          branch: branch.id,
          path,
          version: version.id,
        })
      const changed = [...layer.values()].some((row) =>
        underPath(row.path, path),
      )
      const heldEntries = heldInside(layer, path).map((row) => {
        const rest = row.path.slice(path === "" ? 0 : path.length + 1)
        const [first = "", ...more] = rest.split("/")
        return more.length > 0 ? `${first}/` : first
      })
      if (shown.kind === "missing" && state.kind === "folder")
        return {
          kind: "folder",
          shows: "folder_with_changes",
          version,
          entries: [...new Set(heldEntries)].sort(),
        } satisfies ReadAnswer
      if (shown.kind === "folder" && changed)
        return {
          ...shown,
          shows: "folder_with_changes",
          entries: [
            ...new Set([
              ...shown.entries.filter(
                (entry) =>
                  layerStateAt(
                    layer,
                    `${path === "" ? "" : `${path}/`}${entry.replace(/\/$/u, "")}`,
                  ).kind !== "gone",
              ),
              ...heldEntries,
            ]),
          ].sort(),
        } satisfies ReadAnswer
      return held.length > 0 && shown.kind !== "folder"
        ? { ...shown, shows: "folder_with_changes" as const }
        : shown
    }
    return yield* folderRead(core, input.repository, version, path)
  })

export const listFiles = (
  core: Core,
  input: {
    readonly repository: Repository
    readonly branch: Branch | null
    readonly path: string
    readonly origin: boolean
  },
) =>
  Effect.gen(function* () {
    const path = yield* cleanPath(input.path)
    const version = yield* refreshHead(core, input.repository)
    const files = new Set(
      (yield* custodyGit(input.repository.custody, {
        args: [
          "ls-tree",
          "-r",
          "-z",
          "--name-only",
          "--full-tree",
          version.folder,
          "--",
          ...(path === "" ? [] : [path]),
        ],
      }))
        .split("\0")
        .filter((line) => line !== ""),
    )
    const branch = input.branch
    if (branch !== null && !input.origin) {
      const layer = changesOf(yield* core.store.heldOf(branch.id))
      for (const file of files)
        if (layerStateAt(layer, file).kind === "gone") files.delete(file)
      for (const row of heldInside(layer, path)) files.add(row.path)
      if (branch.checkout !== null) {
        const checkout = branch.checkout
        for (const file of files) if (covers(checkout, file)) files.delete(file)
        const gitDir = yield* worktreeGitDir(checkout.dir)
        const listed = yield* spawnCommand({
          cmd: [
            "git",
            "--git-dir",
            gitDir,
            "--work-tree",
            checkout.dir,
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            ...(path === "" ? ["."] : [path]),
          ],
          cwd: checkout.dir,
          ...custodyScope(),
        })
        for (const file of new TextDecoder().decode(listed.stdout).split("\0"))
          if (file !== "" && covers(checkout, file)) {
            const disk = yield* readOnDisk(checkout.dir, file)
            if (disk !== null) files.add(file)
          }
      }
    }
    return { version, files: [...files].sort() }
  })

export const searchFiles = (
  core: Core,
  input: {
    readonly repository: Repository
    readonly branch: Branch | null
    readonly path: string
    readonly pattern: string
    readonly origin: boolean
  },
) =>
  Effect.gen(function* () {
    const listed = yield* listFiles(core, input)
    const expression = yield* Effect.try({
      try: () => new RegExp(input.pattern, "u"),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null))
    if (expression === null)
      return { version: listed.version, matches: [], invalid: true }
    const branch = input.origin ? null : input.branch
    const layer = changesOf(
      branch === null ? [] : yield* core.store.heldOf(branch.id),
    )
    const reader = core.reader(input.repository)
    const matches: Array<{ path: string; line: number; text: string }> = []
    for (const file of listed.files) {
      if (matches.length >= 200) break
      const own = layerStateAt(layer, file)
      const disk =
        branch?.checkout !== null &&
        branch?.checkout !== undefined &&
        covers(branch.checkout, file)
          ? yield* readOnDisk(branch.checkout.dir, file)
          : null
      const bytes =
        disk !== null
          ? disk.bytes
          : own.kind === "file" && own.held.address !== null
            ? yield* core.store.content(own.held.address)
            : yield* reader
                .read(`${listed.version.folder}:${file}`)
                .pipe(
                  Effect.map((found) =>
                    found.kind === "object" && found.type === "blob"
                      ? found.bytes
                      : null,
                  ),
                )
      if (bytes === null || bytes.length > 4 * 1024 * 1024 || bytes.includes(0))
        continue
      const lines = new TextDecoder().decode(bytes).split("\n")
      for (let at = 0; at < lines.length && matches.length < 200; at += 1)
        if (expression.test(lines[at] ?? ""))
          matches.push({
            path: file,
            line: at + 1,
            text: (lines[at] ?? "").slice(0, 300),
          })
    }
    return { version: listed.version, matches, invalid: false }
  })
