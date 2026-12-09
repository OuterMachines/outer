import type { FolderAdapter } from "#holo/adapter"
import { loadAdapterPackage } from "#holo/adapter-load"
import { BUILT_IN_ADAPTERS } from "#holo/core/core"
import { HoloRefused, refused } from "#holo/core/rules"
import type { Places } from "#holo/places"
import { Effect, Exit, FileSystem, Schema } from "effect"

const InstalledSchema = Schema.Struct({
  adapters: Schema.Array(
    Schema.Struct({ kind: Schema.String, from: Schema.String }),
  ),
})

type Installed = (typeof InstalledSchema.Type)["adapters"][number]

const decodeInstalled = Schema.decodeUnknownEffect(
  Schema.fromJsonString(InstalledSchema),
)

const unreadable = (places: Places) =>
  new HoloRefused({
    code: "adapters_unreadable",
    message: `${places.adapters} is not a list of adapters holo reads: fix it, or remove it and add the adapters again.`,
  })

export const readInstalled = (places: Places) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    if (!(yield* fileSystem.exists(places.adapters))) return []
    const text = yield* fileSystem.readFileString(places.adapters)
    const decoded = yield* decodeInstalled(text).pipe(
      Effect.mapError(() => unreadable(places)),
    )
    return decoded.adapters
  })

const writeInstalled = (places: Places, adapters: ReadonlyArray<Installed>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const written = `${places.adapters}.${String(process.pid)}.new`
    yield* fileSystem.writeFileString(
      written,
      `${JSON.stringify({ adapters }, null, 2)}\n`,
    )
    yield* fileSystem.rename(written, places.adapters)
  })

export const loadInstalled = (places: Places) =>
  Effect.gen(function* () {
    const adapters: Array<FolderAdapter> = []
    const missing = new Map<string, string>()
    const listed = yield* Effect.exit(readInstalled(places))
    if (Exit.isFailure(listed))
      return { adapters, missing, unreadable: unreadable(places).message }
    for (const entry of listed.value) {
      const loaded = yield* Effect.exit(loadAdapterPackage(entry.from, "/"))
      if (Exit.isFailure(loaded)) {
        missing.set(
          entry.kind,
          `the adapter installed from ${entry.from} no longer loads`,
        )
        continue
      }
      if (loaded.value.pack.adapter.kind !== entry.kind) {
        missing.set(
          entry.kind,
          `${entry.from} now calls itself ${loaded.value.pack.adapter.kind}`,
        )
        continue
      }
      adapters.push(loaded.value.pack.adapter)
    }
    return { adapters, missing, unreadable: null }
  })

export const addInstalled = (places: Places, named: string, cwd: string) =>
  Effect.gen(function* () {
    const { pack, from } = yield* loadAdapterPackage(named, cwd)
    const { kind, title } = pack.adapter
    if (from === null)
      return yield* refused(
        "adapter_built_in",
        `${named} is built into holo; there is nothing to add.`,
      )
    if (BUILT_IN_ADAPTERS.some((adapter) => adapter.kind === kind))
      return yield* refused(
        "adapter_kind_taken",
        `${from} calls itself ${kind}, which is a built-in adapter's kind: give it a kind of its own.`,
      )
    const listed = yield* readInstalled(places)
    yield* writeInstalled(places, [
      ...listed.filter((entry) => entry.kind !== kind),
      { kind, from },
    ])
    return {
      kind,
      title,
      from,
      replaced: listed.some((entry) => entry.kind === kind),
    }
  })

export const removeInstalled = (places: Places, kind: string) =>
  Effect.gen(function* () {
    const listed = yield* readInstalled(places)
    const kept = listed.filter((entry) => entry.kind !== kind)
    if (kept.length === listed.length) return false
    yield* writeInstalled(places, kept)
    return true
  })
