import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
import type { VolumeCatalog, VolumeEntry } from "@outer/gate/contracts/volume"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  needsManifestTree,
  openCatalog,
  VolumeError,
  type ProofStore,
} from "@outermachines/volume"
import { Effect } from "effect"
import { volumePages } from "#outer/folders/volume-pages"
import { asVolumeFailure } from "#outer/folders/volume-errors"

const needsReaders: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "unsupported",
  next: "stop",
  message:
    "Update all computers using this Volume before changing its metadata or writing paged files.",
}
export const checkVolumeHead = (
  actor: ContextIdentityRef,
  catalog: VolumeCatalog,
) =>
  Effect.gen(function* () {
    if (!catalog.index && !catalog.management) return yield* Effect.void
    const service = yield* volumePages(
      actor,
      catalog.resource.id,
      !!catalog.management,
    )
    if (!(yield* service.supported)) return yield* Effect.fail(needsReaders)
    return yield* Effect.void
  })
const pageError = (cause: unknown) =>
  new VolumeError({
    code: "unavailable",
    message: "Volume catalog pages are unavailable.",
    cause,
  })
function pageIO(pages: {
  read: (id: string) => Effect.Effect<string, SpaceResourceFailure>
  put: (id: string, body: string) => Effect.Effect<void, SpaceResourceFailure>
}): ProofStore {
  return {
    read: (id) => pages.read(id).pipe(Effect.mapError(pageError)),
    put: (id, body) => pages.put(id, body).pipe(Effect.mapError(pageError)),
  }
}
function inlinePages(): ProofStore {
  const pages = new Map<string, string>()
  return {
    read: (id) => {
      const data = pages.get(id)
      return data === undefined
        ? Effect.fail(pageError(id))
        : Effect.succeed(data)
    },
    put: (id, body) =>
      Effect.sync(() => {
        pages.set(id, body)
      }),
  }
}
export const volumeIndex = (
  actor: ContextIdentityRef,
  catalog: VolumeCatalog,
) =>
  Effect.gen(function* () {
    const service = yield* volumePages(actor, catalog.resource.id)
    const persistent = pageIO(service)
    const store = catalog.index ? persistent : inlinePages()
    const head =
      catalog.index ??
      (yield* openCatalog(store)
        .importEntries(catalog.entries)
        .pipe(Effect.mapError(asVolumeFailure)))
    const index = openCatalog(store, head)
    const paged = (large: boolean, entries: readonly VolumeEntry[]) =>
      Effect.gen(function* () {
        if (catalog.index) {
          if (!(yield* service.supported))
            return yield* Effect.fail(needsReaders)
          return index
        }
        if (
          !large &&
          new TextEncoder().encode(canonicalJson(entries)).length <= 65536
        )
          return undefined
        if (!(yield* service.supported)) return yield* Effect.fail(needsReaders)
        const initial = yield* openCatalog(persistent)
          .importEntries(catalog.entries)
          .pipe(Effect.mapError(asVolumeFailure))
        return openCatalog(persistent, initial)
      })
    const record = (entry: VolumeEntry) =>
      Effect.gen(function* () {
        const entries = catalog.index
          ? []
          : catalog.entries
              .filter((item) => item.commitId !== entry.commitId)
              .map((item) =>
                entry.status === "published" &&
                item.commitId === entry.source?.revision
                  ? { ...item, removedBy: entry.commitId }
                  : item,
              )
        if (!catalog.index) entries.push(entry)
        const tree = yield* paged(needsManifestTree(entry.bytes), entries)
        const next = yield* (tree ?? index)
          .record(entry)
          .pipe(Effect.mapError(asVolumeFailure))
        return tree
          ? { ...catalog, entries: [], index: next }
          : { ...catalog, entries }
      })
    const remove = (name: string, expected: string, id: string) =>
      Effect.gen(function* () {
        const entries = catalog.entries.map((item) =>
          item.commitId === expected ? { ...item, removedBy: id } : item,
        )
        const tree = yield* paged(false, entries)
        const next = yield* (tree ?? index)
          .remove(name, expected, id)
          .pipe(Effect.mapError(asVolumeFailure))
        return tree
          ? { ...catalog, entries: [], index: next }
          : { ...catalog, entries }
      })
    const compact = (moves: VolumeCatalog["moves"]) =>
      Effect.gen(function* () {
        if (moves.length <= 16) return { ...catalog, moves }
        const tree = yield* paged(true, catalog.entries)
        if (!tree) return yield* Effect.fail(needsReaders)
        const updated = yield* tree
          .compact(moves, catalog.generation)
          .pipe(Effect.mapError(asVolumeFailure))
        return { ...catalog, ...updated, entries: [] }
      })
    return {
      compact,
      replica: (id: string) =>
        index.replica(id).pipe(Effect.mapError(asVolumeFailure)),
      lookup: (id: string) =>
        index.lookup(id).pipe(Effect.mapError(asVolumeFailure)),
      resolve: (name: string) =>
        index.resolve(name).pipe(Effect.mapError(asVolumeFailure)),
      removal: (id: string) =>
        index.removal(id).pipe(Effect.mapError(asVolumeFailure)),
      list: (prefix: string, start: number, limit: number) =>
        index.list(prefix, start, limit).pipe(Effect.mapError(asVolumeFailure)),
      revisions: (start: number, limit: number) =>
        index.revisions(start, limit).pipe(Effect.mapError(asVolumeFailure)),
      pending: head.pending,
      bytes: head.bytes,
      record,
      remove,
    }
  })
export function publishedRevision(
  actor: ContextIdentityRef,
  catalog: VolumeCatalog,
  id: string,
) {
  return Effect.gen(function* () {
    const current = catalog.index
      ? yield* (yield* volumeIndex(actor, catalog)).lookup(id)
      : catalog.entries.find((entry) => entry.commitId === id)
    return current?.status === "published" ? current : undefined
  })
}
