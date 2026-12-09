import { FILE_MODE, writeOnDisk } from "#holo/adapters/on-disk"
import { type Core, repositoryOf, versionOf } from "#holo/core/core"
import { warmCheckout } from "#holo/core/prewarm"
import { refreshHead } from "#holo/core/repositories"
import {
  type Covering,
  cleanPath,
  covers,
  refused,
  sparsePatterns,
  widened,
} from "#holo/core/rules"
import type { CheckoutState } from "#holo/store/schema"
import type { Branch, Held } from "#holo/store/store"
import { Effect, FileSystem, Path } from "effect"

type CheckedOut = {
  readonly branch: Branch
  readonly checkout: CheckoutState
  readonly made: boolean
  readonly warmed: ReadonlyArray<string>
}

const cleanFolders = (folders: ReadonlyArray<string>) =>
  Effect.forEach(folders, (folder) => cleanPath(folder)).pipe(
    Effect.map((paths) => [...new Set(paths)].sort()),
  )

const askedCovering = (input: {
  readonly folders: "all" | ReadonlyArray<string>
  readonly leftOut: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const folders =
      input.folders === "all"
        ? ("all" as const)
        : yield* cleanFolders(input.folders)
    const leftOut = yield* cleanFolders(input.leftOut)
    if (folders !== "all" && folders.includes(""))
      return { folders: "all" as const, leftOut } satisfies Covering
    return { folders, leftOut } satisfies Covering
  })

const checkoutDir = (
  core: Core,
  repositoryPath: string,
  branch: Branch,
  asked: string | undefined,
) =>
  Effect.gen(function* () {
    if (asked !== undefined) return asked
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const plain = path.join(
      core.places.checkouts,
      path.basename(repositoryPath),
      branch.name.replaceAll("/", "--"),
    )
    if (!(yield* fileSystem.exists(plain))) return plain
    return `${plain}-${branch.id.slice(2, 8)}`
  })

const heldOntoDisk = (
  core: Core,
  branch: string,
  input: {
    readonly dir: string
    readonly base: string
    readonly rows: ReadonlyArray<Held>
  },
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const row of input.rows) {
      if (row.kind === "gone" || row.address === null)
        yield* fileSystem
          .remove(path.join(input.dir, row.path), { recursive: true })
          .pipe(Effect.ignore)
      else
        yield* writeOnDisk(input.dir, row.path, {
          mode: row.mode ?? FILE_MODE,
          bytes: yield* core.store.content(row.address),
        })
      if (row.basis === input.base)
        yield* core.store.removeHeld(branch, row.path)
      else
        yield* core.store.putHeld({
          ...row,
          kind: "disk",
          address: null,
          mode: null,
        })
    }
  })

export const checkoutBranch = (
  core: Core,
  branch: Branch,
  input: {
    readonly folders: "all" | ReadonlyArray<string>
    readonly leftOut: ReadonlyArray<string>
    readonly dir?: string | undefined
  },
) =>
  core.locked(
    branch.repository,
    Effect.gen(function* () {
      const repository = yield* repositoryOf(core, branch.repository)
      const adapter = yield* core.adapterOf(repository.kind)
      const context = yield* core.contextOf(repository)
      const asked = yield* askedCovering(input)
      const before = branch.checkout
      if (before === null) {
        const held = yield* core.store.heldOf(branch.id)
        let current = branch
        if (held.length === 0 && branch.start.kind === "head") {
          const head = yield* refreshHead(core, repository)
          if (head.id !== branch.base) {
            yield* core.store.setBranchBase(branch.id, head.id)
            current = { ...branch, base: head.id }
          }
        }
        const baseVersion = yield* versionOf(core, current.base)
        const dir = yield* checkoutDir(
          core,
          repository.path,
          current,
          input.dir,
        )
        yield* adapter.checkout(context, {
          dir,
          head: baseVersion.folder,
          patterns: sparsePatterns(asked),
        })
        yield* heldOntoDisk(core, branch.id, {
          dir,
          base: current.base,
          rows: held.filter((row) => covers(asked, row.path)),
        })
        const base = yield* versionOf(core, current.base)
        const warmed = yield* warmCheckout(core, repository, {
          dir,
          covering: asked,
          commit: base.folder,
        })
        const checkout: CheckoutState = {
          dir,
          folders: asked.folders,
          leftOut: asked.leftOut,
          prewarmedFrom: warmed.from,
        }
        yield* core.store.setBranchCheckout(branch.id, checkout)
        yield* core.store.log({
          repository: repository.id,
          branch: branch.id,
          operation: "checkout",
          detail: {
            dir,
            folders: asked.folders,
            leftOut: asked.leftOut,
            warmed: warmed.cloned,
          },
        })
        return {
          branch: { ...current, checkout },
          checkout,
          made: true,
          warmed: warmed.cloned,
        } satisfies CheckedOut
      }
      const covering = widened(before, asked)
      const same =
        JSON.stringify(covering) ===
        JSON.stringify({ folders: before.folders, leftOut: before.leftOut })
      if (same)
        return {
          branch,
          checkout: before,
          made: false,
          warmed: [],
        } satisfies CheckedOut
      const coming = (yield* core.store.heldOf(branch.id)).filter(
        (row) => covers(covering, row.path) && !covers(before, row.path),
      )
      if (adapter.widen === undefined)
        return yield* refused(
          "unsupported",
          `${adapter.title} checkouts cannot be widened.`,
        )
      yield* adapter.widen(context, {
        dir: before.dir,
        patterns: sparsePatterns(covering),
      })
      const checkout: CheckoutState = {
        ...before,
        folders: covering.folders,
        leftOut: covering.leftOut,
      }
      const widenedBranch = { ...branch, checkout }
      yield* heldOntoDisk(core, branch.id, {
        dir: before.dir,
        base: branch.base,
        rows: coming,
      })
      const base = yield* versionOf(core, branch.base)
      const warmed = yield* warmCheckout(core, repository, {
        dir: before.dir,
        covering,
        commit: base.folder,
      })
      yield* core.store.setBranchCheckout(branch.id, checkout)
      yield* core.store.log({
        repository: repository.id,
        branch: branch.id,
        operation: "widen",
        detail: { folders: covering.folders, leftOut: covering.leftOut },
      })
      return {
        branch: widenedBranch,
        checkout,
        made: false,
        warmed: warmed.cloned,
      } satisfies CheckedOut
    }),
  )
