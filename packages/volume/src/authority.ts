import { Effect, Equal, FileSystem, Path, Schema } from "effect"
import { CatalogIndexSchema, emptyIndex } from "#volume/catalog"
import {
  digest,
  digestSchema,
  invalid,
  mismatch,
  stale,
  storageError,
  type VolumeError,
} from "#volume/error"
import { makeFiles, pageStore } from "#volume/files"
import type { ProofStore } from "#volume/manifest"
import { MAX_PAGE_BYTES } from "#volume/tree"
import { WriterSchema, type Writer } from "#volume/writer"

const HeadSchema = Schema.Struct({
  ...WriterSchema.fields,
  index: CatalogIndexSchema,
})
export type Head = typeof HeadSchema.Type
const RecordSchema = Schema.Struct({
  prior: Schema.NullOr(digestSchema),
  head: HeadSchema,
})
export type Snapshot = { readonly head: Head; readonly version: string }
export interface Authority {
  readonly pages: ProofStore
  readonly current: Effect.Effect<Snapshot, VolumeError>
  readonly save: (
    version: string,
    head: Head,
  ) => Effect.Effect<Snapshot, VolumeError>
}
export function matchesVolumeHead(
  expected: string | null,
  next: Writer,
  observed: { readonly version: string; readonly head: unknown },
) {
  return observed.version !== expected && Equal.equals(next, observed.head)
}

const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordSchema), {
  onExcessProperty: "error",
})
export function makeCatalogStore(root: string) {
  return makeFiles(root).pipe(
    Effect.map((files) => pageStore(files, files.home, MAX_PAGE_BYTES)),
  )
}
export function openAuthority(
  root: string,
  initialWriter: string,
): Effect.Effect<Authority, VolumeError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const files = yield* makeFiles(root)
    const { fs, path, home } = files
    const pages = pageStore(files, path.join(home, "catalog"), MAX_PAGE_BYTES)
    const successor = (prior: string | null) =>
      path.join(home, "heads", prior === null ? "first" : prior.slice(7))
    const maximum = 1024 * 1024
    const hint = path.join(home, "last")
    const read = (prior: string | null) =>
      Effect.gen(function* () {
        const body = yield* files.text(successor(prior), maximum)
        const record = yield* parse(body).pipe(
          Effect.mapError(() => mismatch()),
        )
        if (record.prior !== prior) return yield* Effect.fail(mismatch())
        return { head: record.head, version: digest(body) }
      })
    const exists = (prior: string | null) =>
      fs.exists(successor(prior)).pipe(Effect.mapError(storageError))
    const current = Effect.gen(function* () {
      const saved = yield* Effect.result(files.text(hint, 100))
      let prior: string | null =
        saved._tag === "Success" && Schema.is(digestSchema)(saved.success)
          ? saved.success
          : null
      if (prior && !(yield* exists(prior))) prior = null
      let latest = yield* read(prior)
      while (yield* exists(latest.version)) latest = yield* read(latest.version)
      return latest
    })
    const publish = (prior: string | null, head: Head) =>
      Effect.gen(function* () {
        if (!Schema.is(HeadSchema)(head)) return yield* Effect.fail(invalid())
        const body = JSON.stringify({ prior, head })
        if (new TextEncoder().encode(body).length > maximum)
          return yield* Effect.fail(invalid())
        if (!(yield* files.write(successor(prior), body, true)))
          return yield* Effect.fail(stale())
        if (prior) yield* Effect.ignore(files.write(hint, prior))
        return { head, version: digest(body) }
      })
    const save = (version: string, head: Head) =>
      Effect.gen(function* () {
        if ((yield* current).version !== version)
          return yield* Effect.fail(stale())
        return yield* publish(version, head)
      })
    if (!(yield* exists(null))) {
      const first = yield* Effect.result(
        publish(null, {
          index: emptyIndex,
          writer: initialWriter,
          generation: 1,
          moves: [],
        }),
      )
      if (first._tag === "Failure" && first.failure.code !== "stale")
        return yield* Effect.fail(first.failure)
    }
    return { pages, current, save }
  })
}
