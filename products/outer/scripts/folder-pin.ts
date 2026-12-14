import {
  acceptedUpload,
  reconnectFolderRead,
} from "#outer-product/folder-edit-data"
import {
  byteCount,
  wireByteCount,
  ByteCountSchema,
  type ByteCount,
  type ProofStore,
  chunkCount,
  chunkLength,
  makeManifestBuilder,
  makeProofStore,
  proofFor,
  saveProof,
  verifyPiece,
  manifestDigest,
} from "@outermachines/volume"
import { statfs } from "node:fs/promises"
import { BunRuntime } from "@effect/platform-bun"
import { invokeApiOperation } from "@outer/api-client"
import {
  loadApiConnection,
  loadApiCredential,
} from "@outer/api-client/configuration"
import { clientConfigFile } from "@outer/api-client/profiles"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { FolderFileTargetSchema } from "@outer/gate/contracts/space-resources"
import {
  VOLUME_CHUNK_BYTES,
  VolumeManifestSchema,
  VolumeResultSchema,
  VolumeOwnerMutationSchema,
  type VolumeInput,
  type VolumeManifest,
} from "@outer/gate/contracts/volume"
import * as BunServices from "@outer/utils/bun-services"
import { Crypto } from "@outer/utils/crypto"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Console,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Schema,
  Stream,
} from "effect"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"
import { FetchHttpClient } from "effect/http"

const relative = FolderFileTargetSchema.fields.path
const request = Schema.Struct({
  action: Schema.Literals([
    "pin",
    "status",
    "sync",
    "evict",
    "keep-local",
    "keep-both",
  ]),
  path: relative,
  budget: Schema.optional(ByteCountSchema),
})
const pin = Schema.Struct({
  schema: Schema.Literal(1),
  path: relative,
  revision: Schema.String,
  manifest: VolumeManifestSchema,
  pending: Schema.optionalKey(
    Schema.Struct({
      commitId: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
      destination: relative,
      manifest: VolumeManifestSchema,
      original: relative,
      generation: Schema.Int.check(Schema.isGreaterThan(0)),
      expected: Schema.NullOr(Schema.String),
    }),
  ),
})
const fail = (message: string) => Effect.fail(new Error(message))
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(pin), {
  onExcessProperty: "error",
})
const verifiedPrefix = (
  file: FileSystem.File,
  manifest: VolumeManifest,
  pages: ProofStore,
) =>
  Effect.gen(function* () {
    const info = yield* file.stat
    if (info.type !== "File" || Option.getOrElse(info.nlink, () => 1n) !== 1n)
      return yield* fail("unsafe_cache")
    const block = new Uint8Array(VOLUME_CHUNK_BYTES)
    const count = chunkCount(manifest)
    let bytes = 0n
    let next = 0
    for (; next < count; next++) {
      const size = chunkLength(manifest, next)
      if (bytes + BigInt(size) > info.size) break
      let read = 0
      while (read < size) {
        const n = yield* file.read(block.subarray(read, size))
        if (!n) break
        read += n
      }
      if (read !== size) break
      const verified = yield* Effect.result(
        proofFor(pages, manifest, next).pipe(
          Effect.flatMap((proof) =>
            verifyPiece(manifest, next, block.subarray(0, size), proof),
          ),
        ),
      )
      if (verified._tag === "Failure") break
      bytes += BigInt(size)
    }
    return { bytes, next, size: info.size }
  })

const main = Effect.gen(function* () {
  const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
    process.argv[2],
  )
  const file = yield* clientConfigFile({
    explicit: undefined,
    environment: process.env,
  })
  const userId = process.getuid?.()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const crypto = yield* Crypto
  const hash = (value: string | Uint8Array) =>
    crypto
      .digest(
        "SHA-256",
        typeof value === "string" ? new TextEncoder().encode(value) : value,
      )
      .pipe(Effect.map((b) => "sha256:" + Hex.encode(b)))
  const touch = (name: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(name, { recursive: true, mode: 0o700 })
      if ((yield* fs.realPath(name)) !== name)
        return yield* fail("The pin cache must be a private local directory.")
      return name
    })
  const run = (input: typeof request.Type) =>
    Effect.gen(function* () {
      const connection = yield* loadApiConnection({ file, userId })
      const credential = yield* loadApiCredential(connection, userId)
      if (credential.kind !== "computer_local_owner_session")
        return yield* fail("Sign in to your own computer.")
      let destinationHost: string | undefined
      const call = (requestBody: VolumeInput) =>
        Effect.gen(function* () {
          const body: VolumeInput =
            destinationHost && Schema.is(VolumeOwnerMutationSchema)(requestBody)
              ? {
                  protocol: 1,
                  action: "writeAtHost",
                  mutation: requestBody,
                  destination: destinationHost,
                }
              : requestBody
          const data = yield* reconnectFolderRead(
            body.action,
            invokeApiOperation({
              connection,
              credential,
              operationId: "spaceFolders.volumes",
              input: { path: { folderId }, body },
            }).pipe(
              Effect.flatMap((r) =>
                Schema.decodeUnknownEffect(VolumeResultSchema, {
                  onExcessProperty: "error",
                })(r.data),
              ),
            ),
          )
          if ("_tag" in data) return yield* fail(data.code)
          return data
        })
      const scope = yield* hash(
        canonicalJson([
          credential.userId,
          credential.gatewayContext,
          credential.entryComputer,
          folderId,
        ]),
      )
      const root = yield* touch(
        path.join(path.dirname(file), "folder-pins", scope.slice(7)),
      )
      const key = (yield* hash(input.path)).slice(7)
      const lock = path.join(root, "writer")
      const candidate = yield* fs.makeTempDirectoryScoped({ directory: root })
      const marker = String(process.pid) + "-" + (yield* crypto.randomUUIDv4)
      yield* fs.writeFileString(path.join(candidate, marker), "", {
        mode: 0o600,
        flag: "wx",
      })
      const acquire = fs.rename(candidate, lock)
      const retry = Effect.gen(function* () {
        if ((yield* fs.realPath(lock)) !== lock)
          return yield* fail("unsafe_cache")
        const held = yield* fs.readDirectory(lock)
        const name = held[0]
        const match = name ? /^(\d{1,10})-[0-9a-f-]{36}$/u.exec(name) : null
        if (!name || held.length !== 1 || !match || Number(match[1]) <= 0)
          return yield* fail("pin_cache_in_use")
        const stopped = yield* Effect.try({
          try: () => process.kill(Number(match[1]), 0),
          catch: (error) =>
            Predicate.hasProperty(error, "code") && error.code === "ESRCH",
        }).pipe(
          Effect.as(false),
          Effect.catch((gone) => Effect.succeed(gone)),
        )
        if (!stopped) return yield* fail("pin_cache_in_use")
        yield* fs.remove(path.join(lock, name))
        return yield* acquire
      })
      yield* Effect.acquireRelease(
        acquire.pipe(
          Effect.catch(() => retry),
          Effect.mapError(() => new Error("pin_cache_in_use")),
        ),
        () => fs.remove(path.join(lock, marker)).pipe(Effect.orDie),
      )
      const dir = path.join(root, key)
      const work = path.join(dir, "files")
      const record = path.join(dir, "pin.json")
      const incoming = path.join(dir, "incoming")
      const downloading = path.join(dir, "download.json")
      const installing = path.join(dir, "install.json")
      const downloadProofs = path.join(dir, "proofs")
      const detached = path.join(dir, "detached")
      const retiring = path.join(dir, "evict.json")
      const syncDir = (name: string) =>
        Effect.scoped(
          Effect.gen(function* () {
            const d = yield* fs.open(name, { flag: "r", noFollow: true })
            return yield* d.sync
          }),
        )
      const move = (from: string, to: string) =>
        Effect.andThen(fs.rename(from, to), syncDir(dir))
      const forget = (name: string) =>
        Effect.andThen(fs.remove(name), syncDir(dir))
      const transferRecord = (name: string) =>
        Effect.gen(function* () {
          if ((yield* fs.realPath(name)) !== name)
            return yield* fail("unsafe_cache")
          const value = yield* decode(yield* fs.readFileString(name))
          if (value.path !== input.path || value.pending)
            return yield* fail("unsafe_cache")
          return value
        })
      const clearProofs = Effect.gen(function* () {
        if (!(yield* fs.exists(downloadProofs))) return yield* Effect.void
        if ((yield* fs.realPath(downloadProofs)) !== downloadProofs)
          return yield* fail("unsafe_cache")
        return yield* fs.remove(downloadProofs, { recursive: true })
      })
      const finalize = Effect.gen(function* () {
        if (yield* fs.exists(incoming)) yield* move(incoming, work)
        yield* clearProofs
        if ((yield* fs.realPath(work)) !== work)
          return yield* fail("unsafe_cache")
        return yield* move(installing, record)
      })
      if (yield* fs.exists(dir)) {
        if ((yield* fs.realPath(dir)) !== dir)
          return yield* fail("unsafe_cache")
        if (yield* fs.exists(detached)) {
          if (
            (yield* fs.realPath(detached)) !== detached ||
            (yield* fs.exists(work))
          )
            return yield* fail("unsafe_cache")
          yield* move(detached, work)
        }
        if (yield* fs.exists(retiring)) {
          if ((yield* fs.exists(record)) || (yield* fs.realPath(work)) !== work)
            return yield* fail("unsafe_cache")
          if ((yield* fs.readDirectory(work)).length)
            yield* move(retiring, record)
          else yield* forget(retiring)
        }
        if (yield* fs.exists(installing)) {
          if (yield* fs.exists(record)) return yield* fail("unsafe_cache")
          yield* transferRecord(installing)
          yield* finalize
        }
      }
      const existing = yield* fs.exists(record)
      const fileAt = (relativePath: string) =>
        path.join(work, path.basename(relativePath))
      const save = (value: typeof pin.Type, to = record) =>
        Effect.scoped(
          Effect.gen(function* () {
            const tmp = yield* fs.makeTempFileScoped({ directory: dir })
            const handle = yield* fs.open(tmp, {
              flag: "w",
              noFollow: true,
              mode: 0o600,
            })
            yield* handle.writeAll(
              new TextEncoder().encode(canonicalJson(value)),
            )
            yield* handle.sync
            yield* move(tmp, to)
            return {
              state: "ready",
              file: fileAt(value.path),
              revision: value.revision,
              bytes: value.manifest.bytes,
              remaining: 0,
            }
          }),
        )
      const name = path.basename(input.path)
      const partial = path.join(incoming, name)
      const budget =
        input.budget === undefined ? undefined : byteCount(input.budget)
      const reserve = (amount: ByteCount, have = 0n) =>
        Effect.gen(function* () {
          const n = byteCount(amount)
          let total = n
          if (budget !== undefined)
            for (const name of yield* fs.readDirectory(root)) {
              if (name === key || !/^[0-9a-f]{64}$/u.test(name)) continue
              const folder = path.join(root, name)
              let claimed = 0n,
                actual = 0n
              for (const filename of [
                "pin.json",
                "install.json",
                "download.json",
                "evict.json",
              ]) {
                const metadata = path.join(folder, filename)
                if (!(yield* fs.exists(metadata))) continue
                if (
                  filename === "download.json" &&
                  !(yield* fs.exists(path.join(folder, "incoming")))
                )
                  continue
                if ((yield* fs.realPath(metadata)) !== metadata)
                  return yield* fail("unsafe_cache")
                claimed += byteCount(
                  (yield* decode(yield* fs.readFileString(metadata))).manifest
                    .bytes,
                )
              }
              for (const location of ["files", "incoming", "detached"]) {
                const files = path.join(folder, location)
                if (!(yield* fs.exists(files))) continue
                if ((yield* fs.realPath(files)) !== files)
                  return yield* fail("unsafe_cache")
                for (const child of yield* fs.readDirectory(files)) {
                  const target = path.join(files, child)
                  if ((yield* fs.realPath(target)) !== target)
                    return yield* fail("unsafe_cache")
                  const stat = yield* fs.stat(target)
                  if (stat.type !== "File") return yield* fail("unsafe_cache")
                  actual += stat.size
                }
              }
              total += claimed > actual ? claimed : actual
            }
          if (budget !== undefined && total > budget)
            return yield* fail("pin_budget_exceeded")
          if (!existing) {
            const info = yield* Effect.tryPromise(() =>
              statfs(root, { bigint: true }),
            )
            if (
              (n > have ? n - have : 0n) + BigInt(VOLUME_CHUNK_BYTES) >
              info.bavail * info.bsize
            )
              return yield* fail("insufficient_space")
          }
          return yield* Effect.void
        })
      const download = (
        target: string,
        revision: string,
        manifest: VolumeManifest,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* fs.open(target, {
              flag: "a+",
              mode: 0o600,
              noFollow: true,
            })
            const pages = yield* makeProofStore(yield* touch(downloadProofs))
            const prefix = yield* verifiedPrefix(handle, manifest, pages)
            let { bytes, next } = prefix
            if (bytes < prefix.size) {
              if (bytes > BigInt(Number.MAX_SAFE_INTEGER)) {
                bytes = 0n
                next = 0
              }
              yield* handle.truncate(Number(bytes))
            }
            const count = chunkCount(manifest)
            const total = byteCount(manifest.bytes)
            for (let index = next; index < count; index++) {
              const result = yield* call({
                protocol: 1,
                action: "read",
                revision,
                index,
              })
              if (
                !("kind" in result) ||
                result.kind !== "piece" ||
                result.index !== index
              )
                return yield* fail("chunk_missing")
              const b = Base64.decode(result.dataBase64)
              if (b._tag === "Failure") return yield* fail("chunk_invalid")
              yield* verifyPiece(manifest, index, b.success, result.proof).pipe(
                Effect.mapError(() => new Error("chunk_invalid")),
              )
              if (result.proof) yield* saveProof(pages, result.proof)
              yield* handle.writeAll(b.success)
              bytes += BigInt(b.success.byteLength)
            }
            if (bytes !== total || (yield* handle.stat).size !== total)
              return yield* fail("length_mismatch")
            yield* handle.sync
            yield* syncDir(incoming)
            return target
          }),
        )
      if (!existing) {
        let buffered: bigint | undefined
        const receiving = yield* fs.exists(incoming)
        if (receiving) {
          if ((yield* fs.realPath(incoming)) !== incoming)
            return yield* fail("unsafe_cache")
          const names = yield* fs.readDirectory(incoming)
          if (names.some((n) => n !== name)) return yield* fail("unsafe_cache")
          if (names.length) {
            if ((yield* fs.realPath(partial)) !== partial)
              return yield* fail("unsafe_cache")
            const info = yield* fs.stat(partial)
            if (
              info.type !== "File" ||
              Option.getOrElse(info.nlink, () => 1n) !== 1n
            )
              return yield* fail("unsafe_cache")
            buffered = info.size
          }
        }
        const interrupted =
          receiving && (yield* fs.exists(downloading))
            ? yield* transferRecord(downloading)
            : undefined
        if (input.action === "evict") {
          if (buffered !== undefined) {
            yield* fs.remove(partial)
            yield* syncDir(incoming)
          }
          yield* clearProofs
          if (interrupted) yield* forget(downloading)
          return { state: "unpinned" }
        }
        if (input.action !== "pin") {
          if (!interrupted)
            return buffered === undefined
              ? { state: "unpinned" }
              : {
                  state: "partial",
                  path: input.path,
                  buffered: wireByteCount(buffered),
                }
          const { manifest, revision } = interrupted
          const downloaded =
            buffered === undefined
              ? 0n
              : (yield* verifiedPrefix(
                  yield* fs.open(partial, { flag: "r", noFollow: true }),
                  manifest,
                  yield* makeProofStore(yield* touch(downloadProofs)),
                )).bytes
          return {
            state: "partial",
            path: input.path,
            revision,
            bytes: manifest.bytes,
            downloaded: wireByteCount(downloaded),
            remaining: wireByteCount(byteCount(manifest.bytes) - downloaded),
          }
        }
        const ref = yield* call({
          protocol: 1,
          action: "resolve",
          path: input.path,
        })
        if (
          !("integrity" in ref) ||
          ref.file.revision.mode !== "volume" ||
          ref.integrity.kind !== "verified_ranges"
        )
          return yield* fail("missing_revision")
        const revision = ref.file.revision.revision
        yield* reserve(ref.bytes, buffered)
        const info = yield* call({ protocol: 1, action: "manifest", revision })
        if (
          !("manifest" in info) ||
          info.manifest.bytes !== ref.bytes ||
          manifestDigest(info.manifest) !== ref.integrity.manifestDigest
        )
          return yield* fail("manifest_mismatch")
        yield* touch(dir)
        yield* syncDir(root)
        yield* touch(incoming)
        const ready = yield* save(
          {
            schema: 1,
            path: input.path,
            revision,
            manifest: info.manifest,
          },
          downloading,
        )
        yield* download(partial, revision, info.manifest)
        yield* move(downloading, installing)
        yield* finalize
        return ready
      }
      if (
        (yield* fs.realPath(record)) !== record ||
        (yield* fs.realPath(work)) !== work
      )
        return yield* fail("unsafe_cache")
      const base = yield* decode(yield* fs.readFileString(record))
      const inspect = (folder: string) =>
        Effect.gen(function* () {
          const files = yield* fs.readDirectory(folder)
          if (files.length > 1)
            return yield* fail("Keep only the edited file in this pin.")
          const name = files[0]
          const deleted = name === undefined
          const current = deleted
            ? base.path
            : base.path.slice(0, base.path.lastIndexOf("/") + 1) + name
          yield* Schema.decodeUnknownEffect(relative)(current)
          const target = path.join(folder, path.basename(current))
          return { current, target, deleted }
        })
      const location = yield* inspect(work)
      const { deleted, current, target } = location
      const temp = yield* fs.makeTempDirectoryScoped()
      const proofPages = yield* makeProofStore(yield* fs.realPath(temp))
      const scan = <E = never, R = never>(
        receive?: (index: number, b: Uint8Array) => Effect.Effect<void, E, R>,
        at = location,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const builder = makeManifestBuilder(proofPages)
            let bytes = 0n,
              index = 0
            if (!at.deleted) {
              const handle = yield* fs.open(at.target, {
                flag: "r",
                noFollow: true,
              })
              const before = yield* handle.stat
              if (
                before.type !== "File" ||
                Option.getOrElse(before.nlink, () => 1n) !== 1n
              )
                return yield* fail("unsupported_file")
              const block = new Uint8Array(VOLUME_CHUNK_BYTES)
              while (bytes < before.size) {
                const remaining = before.size - bytes
                const count =
                  remaining > BigInt(block.length)
                    ? block.length
                    : Number(remaining)
                let n = 0
                while (n < count) {
                  const read = yield* handle.read(block.subarray(n, count))
                  if (!read) return yield* fail("file_changed")
                  n += read
                }
                const data = block.subarray(0, count)
                yield* builder.append(data)
                if (receive) yield* receive(index, data)
                bytes += BigInt(count)
                index++
              }
              const after = yield* handle.stat
              const modified = (value: Option.Option<Date>) =>
                Option.match(value, {
                  onNone: () => null,
                  onSome: (d) => d.getTime(),
                })
              if (
                before.size !== after.size ||
                modified(before.mtime) !== modified(after.mtime)
              )
                return yield* fail("file_changed")
            }
            return yield* builder.finish()
          }),
        )
      const local = yield* scan()
      const dirty =
        base.pending !== undefined ||
        deleted ||
        current !== base.path ||
        canonicalJson(local) !== canonicalJson(base.manifest)
      const state = {
        state: dirty ? "dirty" : "ready",
        file: target,
        base: base.revision,
        path: current,
        deleted,
        bytes: local.bytes,
        ...(base.pending ? { pendingCommitId: base.pending.commitId } : {}),
      }
      if (input.action === "status" || input.action === "pin") return state
      if (input.action === "evict") {
        if (dirty) return yield* fail("dirty_pin")
        yield* move(work, detached)
        const parked = yield* inspect(detached)
        if (
          parked.deleted ||
          parked.current !== current ||
          canonicalJson(yield* scan(undefined, parked)) !==
            canonicalJson(base.manifest)
        ) {
          yield* move(detached, work)
          return yield* fail("dirty_pin")
        }
        yield* move(record, retiring)
        yield* fs.remove(parked.target)
        yield* syncDir(detached)
        yield* move(detached, work)
        yield* forget(retiring)
        return { state: "unpinned" }
      }
      if (!dirty) return state
      yield* reserve(local.bytes)
      const desc = yield* call({ protocol: 1, action: "describe" })
      if (
        !("writer" in desc) ||
        desc.moves.some((m) => m.state === "switching")
      )
        return yield* fail("writer_unavailable")
      if (desc.here !== desc.writer) destinationHost = desc.writer
      const operation = yield* hash(
        canonicalJson([scope, key, base.revision, current, deleted, local]),
      )
      const recorded = base.pending
      const settle = (pending: NonNullable<typeof recorded>) =>
        Effect.gen(function* () {
          const { destination, manifest, commitId, original } = pending
          const fresh = yield* inspect(work)
          const actual = yield* scan(undefined, fresh)
          const changed =
            fresh.deleted ||
            canonicalJson(actual) !== canonicalJson(manifest) ||
            (fresh.current !== original && fresh.current !== destination)
          if (!changed && fresh.current !== destination) {
            if (yield* fs.exists(fileAt(destination)))
              return yield* fail("pin_destination_in_use")
            yield* fs.rename(fresh.target, fileAt(destination))
            yield* syncDir(work)
          }
          const result = yield* save({
            schema: 1,
            path: destination,
            revision: commitId,
            manifest,
          })
          return changed
            ? {
                state: "dirty",
                path: fresh.current,
                file: fresh.target,
                base: commitId,
                deleted: fresh.deleted,
                bytes: actual.bytes,
              }
            : result
        })
      let pendingStage = false
      let canceled = false
      if (recorded) {
        const prior = yield* call({
          protocol: 1,
          action: "getCommit",
          commitId: recorded.commitId,
        })
        if (!("kind" in prior)) return yield* fail("commit_uncertain")
        if (prior.kind === "published") {
          if (
            prior.file.path !== recorded.destination ||
            prior.file.revision.mode !== "volume" ||
            prior.file.revision.revision !== recorded.commitId
          )
            return yield* fail("commit_uncertain")
          return yield* settle(recorded)
        }
        if (prior.kind !== "stage" && prior.kind !== "absent")
          return yield* fail("commit_uncertain")
        canceled = prior.kind === "stage" && prior.entry.status === "canceled"
        pendingStage = prior.kind === "stage" && !canceled
      }
      const release = Effect.gen(function* () {
        if (!recorded || !pendingStage) return yield* Effect.void
        const result = yield* call({
          protocol: 1,
          generation: recorded.generation,
          action: "cancel",
          commitId: recorded.commitId,
        })
        if (
          !("kind" in result) ||
          result.kind !== "stage" ||
          result.entry.status !== "canceled" ||
          result.entry.commitId !== recorded.commitId
        )
          return yield* fail("commit_uncertain")
        return yield* Effect.void
      })
      const latest = yield* call({
        protocol: 1,
        action: "resolve",
        path: base.path,
      }).pipe(
        Effect.catchIf(
          (e) => e instanceof Error && e.message === "not_found",
          () => Effect.succeed(null),
        ),
      )
      let head: string | null = null
      if (latest !== null) {
        if (!("file" in latest) || latest.file.revision.mode !== "volume")
          return yield* fail("target_unavailable")
        head = latest.file.revision.revision
      }
      const conflict = head !== base.revision
      const rename = current !== base.path
      const change = { generation: desc.generation, protocol: 1 as const }
      if (!head && deleted) {
        yield* release
        yield* forget(record)
        return { state: "deleted" }
      }
      if (conflict && input.action === "sync")
        return { ...state, state: "conflict", remote: head }
      if (deleted) {
        yield* release
        if (!head) return yield* fail("target_unavailable")
        if (conflict && input.action === "keep-both") {
          yield* forget(record)
          return { state: "unpinned" }
        }
        const operationId = conflict
          ? yield* hash(canonicalJson([operation, head]))
          : operation
        const result = yield* call({
          ...change,
          action: "delete",
          path: base.path,
          expected: head,
          operationId,
        })
        if (
          !("kind" in result) ||
          result.kind !== "removed" ||
          result.operationId !== operationId
        )
          return yield* fail("delete_uncertain")
        yield* forget(record)
        return { state: "deleted" }
      }
      const copy = conflict && input.action === "keep-both"
      const destination = copy
        ? current + ".conflict-" + operation.slice(7, 15)
        : current
      const expected = copy || rename ? null : head
      const reusable =
        recorded &&
        !canceled &&
        recorded.generation === desc.generation &&
        recorded.original === current &&
        recorded.destination === destination &&
        recorded.expected === expected &&
        canonicalJson(recorded.manifest) === canonicalJson(local)
      const commitId = reusable
        ? recorded.commitId
        : yield* hash(
            canonicalJson([
              operation,
              head,
              destination,
              yield* crypto.randomUUIDv4,
            ]),
          )
      if (!reusable) yield* release
      const pending = {
        commitId,
        destination,
        manifest: local,
        original: current,
        generation: desc.generation,
        expected,
      }
      yield* save({ ...base, pending })
      const begin = {
        ...change,
        action: "begin",
        commitId,
        path: destination,
        expected,
        manifest: local,
      } as const
      const started = yield* call(
        rename && !copy && head
          ? { ...begin, source: { path: base.path, revision: head } }
          : begin,
      )
      const published = "kind" in started && started.kind === "published"
      if (!published) {
        const request = { ...change, commitId }
        let missing = new Set<number>()
        let next: number | undefined = 0
        const count = chunkCount(local)
        const again = yield* scan((index, b) =>
          Effect.gen(function* () {
            if (index === next) {
              const progress = yield* call({
                ...request,
                action: "progress",
                ...(index ? { start: index } : {}),
              })
              if (
                !("missing" in progress) ||
                progress.entry.commitId !== commitId
              )
                return yield* fail("stage_unavailable")
              next = progress.nextIndex
              if (next !== undefined && (next <= index || next >= count))
                return yield* fail("invalid_progress")
              const end = next ?? count
              if (progress.missing.some((i) => i < index || i >= end))
                return yield* fail("invalid_progress")
              missing = new Set(progress.missing)
            }
            if (!missing.has(index)) return yield* Effect.void
            const proof = yield* proofFor(proofPages, local, index)
            const digest = yield* verifyPiece(local, index, b, proof)
            const verified = yield* call({
              ...request,
              action: "put",
              index,
              dataBase64: Base64.encode(b),
              ...(proof ? { proof } : {}),
            })
            if (
              !("kind" in verified) ||
              verified.kind !== "verified" ||
              verified.index !== index ||
              verified.digest !== digest
            )
              return yield* fail("chunk_invalid")
            return yield* Effect.void
          }),
        )
        if (canonicalJson(local) !== canonicalJson(again))
          return yield* fail("file_changed")
        if (
          !(yield* acceptedUpload(
            call({ ...request, action: "accept" }),
            pending,
          ))
        )
          return yield* fail("stage_incomplete")
        const result = yield* call({ ...request, action: "commit" })
        if (
          !("file" in result) ||
          result.file.revision.mode !== "volume" ||
          result.file.revision.revision !== commitId
        )
          return yield* fail("commit_uncertain")
      }
      return yield* settle(pending)
    })
  const execute = (value: unknown) =>
    Schema.decodeUnknownEffect(request, { onExcessProperty: "error" })(
      value,
    ).pipe(
      Effect.flatMap(run),
      Effect.scoped,
      Effect.catch((e) =>
        Effect.succeed({
          state: "error",
          reason: e instanceof Error ? e.message : "unavailable",
        }),
      ),
      Effect.flatMap((result) => Console.log(canonicalJson(result))),
    )
  if (process.argv[3] === "--batch")
    return yield* Stream.fromAsyncIterable(
      Bun.stdin.stream(),
      () => new Error("input closed"),
    ).pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) =>
        Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
          line,
        ).pipe(Effect.flatMap(execute)),
      ),
    )
  const [action, pathArg, budget] = process.argv.slice(3)
  return yield* execute(
    budget === undefined
      ? { action, path: pathArg }
      : {
          action,
          path: pathArg,
          budget: /^\d+$/u.test(budget)
            ? wireByteCount(BigInt(budget))
            : budget,
        },
  )
})
BunRuntime.runMain(
  main.pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(BunServices.layer),
  ),
)
