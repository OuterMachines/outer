import { readDirectoryStats } from "@outer/services/sandbox"
import { Effect, Fiber, FileSystem, type Scope, Semaphore } from "effect"
import {
  IGNORE_FILE,
  type IgnoreScope,
  ignoreScope,
} from "@outer/gate/contracts/ignore-scope"

const WARM_DIRECTORY_CONCURRENCY = 8
const warmReads = Semaphore.makeUnsafe(WARM_DIRECTORY_CONCURRENCY)

const WARM_ENTRY_BUDGET = 50_000

function warmDirectory(
  absolute: string,
  prefix: string,
  inherited: IgnoreScope,
  seen: { entries: number },
): Effect.Effect<void, never, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    if (seen.entries > WARM_ENTRY_BUDGET) return
    const listed = yield* warmReads.withPermits(1)(readDirectoryStats(absolute))
    seen.entries += listed.length
    const scope = listed.some(
      (stat) => stat.name === IGNORE_FILE && stat.kind === "file",
    )
      ? inherited.including(
          prefix,
          yield* (yield* FileSystem.FileSystem).readFileString(
            `${absolute}/${IGNORE_FILE}`,
          ),
        )
      : inherited
    yield* Effect.forEach(
      listed.filter((stat) => {
        const relative = prefix === "" ? stat.name : `${prefix}/${stat.name}`
        return stat.kind === "directory" && !scope.ignores(relative, true)
      }),
      (stat) =>
        warmDirectory(
          `${absolute}/${stat.name}`,
          prefix === "" ? stat.name : `${prefix}/${stat.name}`,
          scope,
          seen,
        ),
      { concurrency: "unbounded", discard: true },
    )
  }).pipe(Effect.ignore)
}

type Warming = { fiber: Fiber.Fiber<void> | undefined; done: boolean }

const warming = new Map<string, Warming>()

const warmedAhead = new Set<string>()

export function warmTree(root: string) {
  return warmDirectory(root, "", ignoreScope(), { entries: 0 })
}

export function markWarmed(root: string) {
  return Effect.sync(() => {
    warmedAhead.add(root)
  })
}

export function startWarming(root: string, scope: Scope.Scope) {
  return Effect.gen(function* () {
    if (warmedAhead.delete(root)) return
    const entry: Warming = { fiber: undefined, done: false }
    warming.set(root, entry)
    entry.fiber = yield* warmDirectory(root, "", ignoreScope(), {
      entries: 0,
    }).pipe(
      Effect.withSpan("copy_on_edit.warm"),
      Effect.ensuring(
        Effect.sync(() => {
          entry.done = true
          if (warming.get(root) === entry) warming.delete(root)
        }),
      ),
      Effect.forkIn(scope),
    )
  })
}

export function stopWarming(root: string) {
  return Effect.suspend(() => {
    const entry = warming.get(root)
    warming.delete(root)
    return entry?.fiber === undefined || entry.done
      ? Effect.void
      : Fiber.interrupt(entry.fiber).pipe(Effect.forkDetach, Effect.asVoid)
  })
}
