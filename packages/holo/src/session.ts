import { type Core, branchOf } from "#holo/core/core"
import { openBranch, type StartAsked } from "#holo/core/branches"
import { repositoryFor } from "#holo/core/repositories"
import { refused, underPath } from "#holo/core/rules"
import type { Branch, Repository } from "#holo/store/store"
import { Effect, FileSystem } from "effect"

export type Session = {
  readonly dir: string
  readonly branchId: string | null
  readonly branchName: string | null
  readonly autoCreate: boolean
}

export type Resolved = {
  readonly repository: Repository
  readonly branch: Branch | null
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567"

const autoBranchName = () => {
  const at = new Date()
  const two = (value: number) => String(value).padStart(2, "0")
  const stamp = `${String(at.getFullYear())}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`
  const tail = [...crypto.getRandomValues(new Uint8Array(4))]
    .map((byte) => BASE32[byte % 32])
    .join("")
  return `agent-${stamp}-${tail}`
}

const realDir = (dir: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    return yield* fileSystem.realPath(dir).pipe(Effect.orElseSucceed(() => dir))
  })

const branchAtDir = (core: Core, dir: string) =>
  Effect.gen(function* () {
    const real = yield* realDir(dir)
    for (const repository of yield* core.store.repositoryList())
      for (const branch of yield* core.store.branchList(repository.id))
        if (
          branch.state === "open" &&
          branch.checkout !== null &&
          (underPath(real, branch.checkout.dir) ||
            underPath(dir, branch.checkout.dir))
        )
          return { repository, branch }
    return null
  })

export const repositoryAtDir = (core: Core, dir: string) =>
  Effect.gen(function* () {
    const inCheckout = yield* branchAtDir(core, dir)
    if (inCheckout !== null) return inCheckout.repository
    const real = yield* realDir(dir)
    if (underPath(real, core.places.root) || underPath(dir, core.places.root))
      return yield* refused(
        "holo_folder",
        `${dir} is inside holo's own folder and is not a repository holo works on.`,
      )
    return yield* repositoryFor(core, dir)
  })

export const resolveSession = (core: Core, session: Session) =>
  Effect.gen(function* () {
    if (session.branchId !== null) {
      const branch = yield* branchOf(core, session.branchId)
      const repository = yield* core.store.repository(branch.repository)
      if (repository === undefined)
        return yield* refused("not_found", "That branch's repository is gone.")
      return { repository, branch } satisfies Resolved
    }
    if (session.branchName === null) {
      const inCheckout = yield* branchAtDir(core, session.dir)
      if (inCheckout !== null) return inCheckout satisfies Resolved
    }
    const repository = yield* repositoryAtDir(core, session.dir)
    if (session.branchName === null)
      return { repository, branch: null } satisfies Resolved
    const named = yield* core.store.branchNamed(
      repository.id,
      session.branchName,
    )
    return { repository, branch: named ?? null } satisfies Resolved
  })

export const ensureBranch = (
  core: Core,
  session: Session,
  resolved: Resolved,
  start: StartAsked = { kind: "head" },
) =>
  Effect.gen(function* () {
    if (resolved.branch !== null) return resolved.branch
    if (session.branchName === null && !session.autoCreate)
      return yield* refused(
        "no_branch",
        "Name a branch to work on: holo works on a branch of its own and never on your folder.",
      )
    return yield* openBranch(core, resolved.repository, {
      name: session.branchName ?? autoBranchName(),
      start,
    })
  })
