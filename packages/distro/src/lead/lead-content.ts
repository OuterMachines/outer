import { createHash, type Hash } from "node:crypto"
import type { LeadContentAddress } from "@outer/gate/contracts/lead"
import {
  LEAD_MAX_CHUNK_BYTES,
  type LeadGet,
  type LeadGetAnswer,
  type LeadPut,
  type LeadPutAnswer,
} from "@outer/gate/contracts/lead-verbs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { and, eq, inArray, lte } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Schedule,
  Semaphore,
  Stream,
} from "effect"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { LeadContentHere } from "#outer/lead/lead-ports"
import {
  outerLeadCarryContent,
  outerLeadContent,
  outerLeadContentHolders,
  outerLeadContentUploads,
} from "#outer/lead/lead-schema"

export class LeadContentError extends Data.TaggedError("LeadContentError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

type LeadContentApi = {
  readonly put: (
    owner: string,
    request: LeadPut,
  ) => Effect.Effect<LeadPutAnswer, LeadContentError>
  readonly get: (
    owner: string,
    request: LeadGet,
  ) => Effect.Effect<LeadGetAnswer, LeadContentError>
  readonly getUpload: LeadContentApi["get"]
  readonly absent: (
    owner: string,
    addresses: ReadonlyArray<LeadContentAddress>,
  ) => Effect.Effect<ReadonlyArray<LeadContentAddress>, LeadContentError>
  readonly journalTook: (
    owner: string,
    addresses: ReadonlyArray<LeadContentAddress>,
  ) => Effect.Effect<void, LeadContentError>
  readonly adopt: (
    owner: string,
    address: LeadContentAddress,
  ) => Effect.Effect<boolean, LeadContentError>
  readonly holdVersion: (
    owner: string,
    version: { readonly root: string; readonly parent: Option.Option<string> },
  ) => Effect.Effect<number, LeadContentError>
  readonly holdAddresses: (
    owner: string,
    addresses: ReadonlyArray<LeadContentAddress>,
  ) => Effect.Effect<number, LeadContentError>
  readonly keepMany: (
    owner: string,
    contents: ReadonlyArray<{
      readonly address: LeadContentAddress
      readonly bytes: Uint8Array
    }>,
  ) => Effect.Effect<ReadonlyArray<LeadContentAddress>, LeadContentError>
  readonly letGoOf: (
    owner: string,
    addresses: ReadonlyArray<LeadContentAddress>,
    labelledBy?: string,
  ) => Effect.Effect<void, LeadContentError>
  readonly carryLabels: (
    owner: string,
    task: Option.Option<string>,
  ) => Effect.Effect<
    ReadonlyArray<{
      readonly address: string
      readonly task: string
      readonly putAt: string
    }>,
    LeadContentError
  >
}

export class LeadContent extends Context.Service<LeadContent, LeadContentApi>()(
  "@outer/distro/LeadContent",
) {}

type Held = { readonly size: number; readonly complete: boolean }

const hexOf = (address: LeadContentAddress) => address.slice("sha256:".length)
const addressOfBytes = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`
const HASHING_KEPT = 4_096
const KEPT_FILES_AT_ONCE = 16

const HOLDERS_AT_ONCE = 400
const STALE_UPLOAD_MILLIS = 24 * 60 * 60 * 1000
const STALE_UPLOAD_SWEEP_EVERY = Duration.hours(6)

export const LEAD_HOLDS_NO_CONTENT =
  "This owner holds no complete content at this address."

const chunksOfAddresses = (addresses: ReadonlyArray<string>) => {
  const chunks: Array<ReadonlyArray<string>> = []
  for (let at = 0; at < addresses.length; at += HOLDERS_AT_ONCE)
    chunks.push(addresses.slice(at, at + HOLDERS_AT_ONCE))
  return chunks
}

export const leadContentLayer = Layer.effect(
  LeadContent,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const here = yield* LeadContentHere
    const folder = here.contentFolder
    const uploads = yield* Semaphore.make(1)
    const addressLocks = new Map<
      string,
      { readonly lock: Semaphore.Semaphore; users: number }
    >()
    const oneAtATime = <A, E, R>(
      address: string,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const known = addressLocks.get(address)
          if (known !== undefined) {
            known.users += 1
            return known
          }
          const made = { lock: Semaphore.makeUnsafe(1), users: 1 }
          addressLocks.set(address, made)
          return made
        }),
        (held) => held.lock.withPermits(1)(effect),
        (held) =>
          Effect.sync(() => {
            held.users -= 1
            if (held.users === 0) addressLocks.delete(address)
          }),
      )
    const folderStore = here.folders
    const inFolderStore = (address: LeadContentAddress) =>
      Option.isNone(folderStore)
        ? Effect.succeed(Option.none<number>())
        : folderStore.value.sizeOf(address)
    const presentSize = (address: LeadContentAddress) =>
      Effect.gen(function* () {
        const row = yield* rowOf(address)
        if (
          row?.complete === true &&
          (yield* sizeOf(fileOf(address))) === row.size
        )
          return Option.some(row.size)
        return yield* inFolderStore(address)
      })
    const heldFor = (owner: string, address: LeadContentAddress) =>
      Effect.gen(function* () {
        if (!(yield* ownerHolds(owner, [address])).has(address))
          return Option.none<number>()
        const size = yield* presentSize(address)
        if (Option.isNone(size)) return size
        return (yield* keptHere(address, size.value))
          ? size
          : Option.none<number>()
      })
    const ownerHolds = (owner: string, addresses: ReadonlyArray<string>) =>
      addresses.length === 0
        ? Effect.succeed(new Set<string>())
        : database.db
            .select({ address: outerLeadContentHolders.address })
            .from(outerLeadContentHolders)
            .where(
              and(
                eq(outerLeadContentHolders.owner, owner),
                inArray(outerLeadContentHolders.address, [
                  ...new Set(addresses),
                ]),
              ),
            )
            .all()
            .pipe(Effect.map((rows) => new Set(rows.map((row) => row.address))))
    const failed = (message: string) => (cause: unknown) =>
      new LeadContentError({ message, cause })
    const journalHeld = here.journalHeld
    const fileOf = (address: LeadContentAddress) =>
      path.join(folder, hexOf(address))
    const partOf = (owner: string, address: LeadContentAddress) =>
      path.join(folder, "uploads", owner, `${hexOf(address)}.part`)
    const sizeOf = (file: string) =>
      fs
        .exists(file)
        .pipe(
          Effect.flatMap((exists) =>
            exists
              ? fs.stat(file).pipe(Effect.map((info) => Number(info.size)))
              : Effect.succeed<number | null>(null),
          ),
        )
    const digestOf = (file: string) =>
      Effect.gen(function* () {
        const hash = createHash("sha256")
        yield* fs
          .stream(file)
          .pipe(
            Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))),
          )
        return `sha256:${hash.digest("hex")}`
      })
    const rowOf = (address: LeadContentAddress) =>
      database.db
        .select()
        .from(outerLeadContent)
        .where(eq(outerLeadContent.address, address))
        .get()
    const setRow = (address: LeadContentAddress, held: Held) =>
      withSqliteTransaction(
        database.db
          .insert(outerLeadContent)
          .values({ address, ...held })
          .onConflictDoUpdate({ target: outerLeadContent.address, set: held })
          .run(),
        database,
      )
    const uploadOf = (owner: string, address: LeadContentAddress) =>
      database.db
        .select()
        .from(outerLeadContentUploads)
        .where(
          and(
            eq(outerLeadContentUploads.owner, owner),
            eq(outerLeadContentUploads.address, address),
          ),
        )
        .get()
    const holds = (owner: string, address: LeadContentAddress) =>
      database.db
        .select({ address: outerLeadContentHolders.address })
        .from(outerLeadContentHolders)
        .where(
          and(
            eq(outerLeadContentHolders.owner, owner),
            eq(outerLeadContentHolders.address, address),
          ),
        )
        .get()
        .pipe(Effect.map((row) => row !== undefined))
    const letGo = (owner: string, address: LeadContentAddress) =>
      withSqliteTransaction(
        database.db
          .delete(outerLeadContentHolders)
          .where(
            and(
              eq(outerLeadContentHolders.owner, owner),
              eq(outerLeadContentHolders.address, address),
            ),
          )
          .run(),
        database,
      )
    const hashing = new Map<string, { readonly hash: Hash; count: number }>()
    const JOURNAL_CACHE_ENTRIES = 32
    const JOURNAL_CACHE_BYTES = 16 * 1024 * 1024
    const journalBytesCache = new Map<string, Uint8Array>()
    let journalBytesCached = 0
    const cacheJournalBytes = (
      address: LeadContentAddress,
      bytes: Uint8Array,
    ) => {
      if (bytes.byteLength > JOURNAL_CACHE_BYTES) return
      const prior = journalBytesCache.get(address)
      if (prior !== undefined) {
        journalBytesCache.delete(address)
        journalBytesCached -= prior.byteLength
      }
      journalBytesCache.set(address, bytes)
      journalBytesCached += bytes.byteLength
      for (const oldest of journalBytesCache.keys()) {
        if (
          journalBytesCache.size <= 1 ||
          (journalBytesCache.size <= JOURNAL_CACHE_ENTRIES &&
            journalBytesCached <= JOURNAL_CACHE_BYTES)
        )
          break
        const dropped = journalBytesCache.get(oldest)
        journalBytesCache.delete(oldest)
        if (dropped !== undefined) journalBytesCached -= dropped.byteLength
      }
    }
    const readJournalBytes = (address: LeadContentAddress) =>
      Effect.gen(function* () {
        const cached = journalBytesCache.get(address)
        if (cached !== undefined) {
          journalBytesCache.delete(address)
          journalBytesCache.set(address, cached)
          return Option.some(cached)
        }
        const bytes = yield* here.journalBytes(address)
        if (Option.isSome(bytes)) cacheJournalBytes(address, bytes.value)
        return bytes
      })
    const hashingKey = (owner: string, address: LeadContentAddress) =>
      `${owner}\n${address}`
    const hashPiece = (
      owner: string,
      address: LeadContentAddress,
      at: number,
      bytes: Uint8Array,
    ) => {
      const key = hashingKey(owner, address)
      const running = hashing.get(key)
      if (at === 0) {
        if (hashing.size >= HASHING_KEPT) hashing.clear()
        hashing.set(key, {
          hash: createHash("sha256").update(bytes),
          count: bytes.byteLength,
        })
        return
      }
      if (running === undefined || running.count !== at) {
        hashing.delete(key)
        return
      }
      running.hash.update(bytes)
      running.count += bytes.byteLength
    }
    const digestOfUpload = (
      owner: string,
      address: LeadContentAddress,
      size: number,
    ) =>
      Effect.suspend(() => {
        const key = hashingKey(owner, address)
        const running = hashing.get(key)
        hashing.delete(key)
        return running !== undefined && running.count === size
          ? Effect.succeed(`sha256:${running.hash.digest("hex")}`)
          : digestOf(partOf(owner, address))
      })
    const dropUpload = (owner: string, address: LeadContentAddress) =>
      Effect.gen(function* () {
        hashing.delete(hashingKey(owner, address))
        yield* fs.remove(partOf(owner, address), { force: true })
        yield* withSqliteTransaction(
          database.db
            .delete(outerLeadContentUploads)
            .where(
              and(
                eq(outerLeadContentUploads.owner, owner),
                eq(outerLeadContentUploads.address, address),
              ),
            )
            .run(),
          database,
        )
      })
    const forgetShared = (address: LeadContentAddress) =>
      Effect.gen(function* () {
        yield* fs.remove(fileOf(address), { force: true })
        yield* withSqliteTransaction(
          database.db
            .delete(outerLeadContent)
            .where(eq(outerLeadContent.address, address))
            .run(),
          database,
        )
      })
    const settledShared = (address: LeadContentAddress) =>
      Effect.gen(function* () {
        const row = yield* rowOf(address)
        const kept = yield* sizeOf(fileOf(address))
        if (row?.complete === true) {
          if (kept === row.size) return row satisfies Held
          yield* forgetShared(address)
          return undefined
        }
        if (kept === null) return undefined
        if ((yield* digestOf(fileOf(address))) === address) {
          const done = { size: kept, complete: true }
          yield* setRow(address, done)
          return done satisfies Held
        }
        yield* forgetShared(address)
        return undefined
      })
    const stagedOf = (address: LeadContentAddress) =>
      path.join(
        folder,
        `${hexOf(address)}.${globalThis.crypto.randomUUID()}.whole`,
      )
    const linkedFromStore = (address: LeadContentAddress, staged: string) =>
      Option.isNone(folderStore)
        ? Effect.succeed(false)
        : fs.link(folderStore.value.pathOf(address), staged).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          )
    const keptHere = (address: LeadContentAddress, size: number) =>
      Effect.gen(function* () {
        const row = yield* rowOf(address)
        if (
          row?.complete === true &&
          row.size === size &&
          (yield* sizeOf(fileOf(address))) === size
        )
          return true
        if (Option.isNone(folderStore)) return false
        const store = folderStore.value
        yield* fs.makeDirectory(folder, { recursive: true })
        const staged = stagedOf(address)
        const copied =
          (yield* linkedFromStore(address, staged)) ||
          (yield* store.copyTo(address, staged).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ))
        if (!copied || (yield* sizeOf(staged)) !== size) {
          yield* fs.remove(staged, { force: true })
          return false
        }
        yield* fs.rename(staged, fileOf(address))
        yield* setRow(address, { size, complete: true })
        return true
      })
    const sharedWithStore = (address: LeadContentAddress) =>
      Effect.gen(function* () {
        const staged = stagedOf(address)
        if (
          (yield* linkedFromStore(address, staged)) &&
          (yield* sizeOf(staged)) === (yield* sizeOf(fileOf(address)))
        )
          yield* fs.rename(staged, fileOf(address))
        yield* fs.remove(staged, { force: true })
      })
    const putPiece = (owner: string, request: LeadPut) =>
      uploads
        .withPermits(1)(
          Effect.gen(function* () {
            if (
              (yield* journalHeld(owner, [request.address]).pipe(
                Effect.mapError(
                  failed("The lead's Journal content could not be read."),
                ),
              )).size > 0
            )
              return {
                outcome: "held",
                held: request.size,
                complete: true,
              } satisfies LeadPutAnswer
            if (yield* holds(owner, request.address)) {
              const shared = yield* settledShared(request.address)
              if (shared !== undefined) {
                if (shared.size !== request.size)
                  return {
                    outcome: "refused",
                    reason: "digest_mismatch",
                    message: `This owner holds the address at ${shared.size} bytes, not ${request.size}.`,
                    held: shared.size,
                  } satisfies LeadPutAnswer
                return {
                  outcome: "held",
                  held: shared.size,
                  complete: true,
                } satisfies LeadPutAnswer
              }
              yield* letGo(owner, request.address)
            }
            const upload = yield* uploadOf(owner, request.address)
            const part = partOf(owner, request.address)
            if (upload !== undefined && upload.size !== request.size) {
              yield* dropUpload(owner, request.address)
              return {
                outcome: "refused",
                reason: "digest_mismatch",
                message:
                  "This owner's upload of the address was begun with another size, so the lead dropped it; put it again from 0.",
                held: 0,
              } satisfies LeadPutAnswer
            }
            const count =
              upload === undefined
                ? 0
                : Math.min((yield* sizeOf(part)) ?? 0, request.size)
            if (request.offset !== count)
              return {
                outcome: "refused",
                reason: "offset_mismatch",
                message: `The lead holds ${count} bytes of this owner's upload; continue from there.`,
                held: count,
              } satisfies LeadPutAnswer
            if (
              request.bytes.byteLength > LEAD_MAX_CHUNK_BYTES ||
              count + request.bytes.byteLength > request.size
            )
              return {
                outcome: "refused",
                reason: "too_large",
                message:
                  "The piece runs past the content's size or past the largest piece the lead takes.",
                held: count,
              } satisfies LeadPutAnswer
            yield* fs.makeDirectory(path.dirname(part), { recursive: true })
            if (upload === undefined)
              yield* withSqliteTransaction(
                database.db
                  .insert(outerLeadContentUploads)
                  .values({
                    owner,
                    address: request.address,
                    size: request.size,
                  })
                  .run(),
                database,
              )
            if (count === 0) yield* fs.writeFile(part, request.bytes)
            else {
              yield* fs.truncate(part, count)
              yield* fs.writeFile(part, request.bytes, { flag: "a" })
            }
            hashPiece(owner, request.address, count, request.bytes)
            const now = count + request.bytes.byteLength
            if (now < request.size)
              return {
                outcome: "held",
                held: now,
                complete: false,
              } satisfies LeadPutAnswer
            if (
              (yield* digestOfUpload(owner, request.address, request.size)) !==
              request.address
            ) {
              yield* dropUpload(owner, request.address)
              return {
                outcome: "refused",
                reason: "digest_mismatch",
                message:
                  "The bytes put do not hash to the address, so the lead dropped them; put them again from 0.",
                held: 0,
              } satisfies LeadPutAnswer
            }
            const keptInStore = yield* inFolderStore(request.address)
            if (
              (yield* settledShared(request.address)) === undefined &&
              !(
                Option.isSome(keptInStore) &&
                keptInStore.value === request.size &&
                (yield* keptHere(request.address, request.size))
              )
            ) {
              yield* fs.rename(part, fileOf(request.address))
              yield* setRow(request.address, {
                size: request.size,
                complete: true,
              })
            }
            yield* withSqliteTransaction(
              Effect.gen(function* () {
                yield* database.db
                  .insert(outerLeadContentHolders)
                  .values({ owner, address: request.address })
                  .onConflictDoNothing()
                  .run()
                yield* database.db
                  .delete(outerLeadContentUploads)
                  .where(
                    and(
                      eq(outerLeadContentUploads.owner, owner),
                      eq(outerLeadContentUploads.address, request.address),
                    ),
                  )
                  .run()
              }),
              database,
            )
            yield* fs.remove(part, { force: true })
            return {
              outcome: "held",
              held: request.size,
              complete: true,
            } satisfies LeadPutAnswer
          }),
        )
        .pipe(
          Effect.mapError(failed("The lead could not keep the content put.")),
        )
    const whole = (size: number) =>
      ({ outcome: "held", held: size, complete: true }) satisfies LeadPutAnswer
    const putWhole = (owner: string, request: LeadPut) =>
      Effect.gen(function* () {
        if ((yield* journalHeld(owner, [request.address])).size > 0)
          return whole(request.size)
        if (Option.isSome(yield* heldFor(owner, request.address)))
          return whole(request.size)
        if (addressOfBytes(request.bytes) !== request.address)
          return {
            outcome: "refused",
            reason: "digest_mismatch",
            message:
              "The bytes put do not hash to the address, so the lead dropped them; put them again from 0.",
            held: 0,
          } satisfies LeadPutAnswer
        const keptInStore = yield* inFolderStore(request.address)
        if (
          Option.isSome(keptInStore) &&
          keptInStore.value === request.size &&
          (yield* keptHere(request.address, request.size))
        ) {
          yield* withSqliteTransaction(
            database.db
              .insert(outerLeadContentHolders)
              .values({ owner, address: request.address })
              .onConflictDoNothing()
              .run(),
            database,
          )
          return whole(request.size)
        }
        yield* fs.makeDirectory(folder, { recursive: true })
        const staged = stagedOf(request.address)
        yield* fs.writeFile(staged, request.bytes)
        yield* fs.rename(staged, fileOf(request.address))
        yield* withSqliteTransaction(
          Effect.gen(function* () {
            yield* database.db
              .insert(outerLeadContent)
              .values({
                address: request.address,
                size: request.size,
                complete: true,
              })
              .onConflictDoUpdate({
                target: outerLeadContent.address,
                set: { size: request.size, complete: true },
              })
              .run()
            yield* database.db
              .insert(outerLeadContentHolders)
              .values({ owner, address: request.address })
              .onConflictDoNothing()
              .run()
            yield* database.db
              .delete(outerLeadContentUploads)
              .where(
                and(
                  eq(outerLeadContentUploads.owner, owner),
                  eq(outerLeadContentUploads.address, request.address),
                ),
              )
              .run()
          }),
          database,
        )
        yield* fs.remove(partOf(owner, request.address), { force: true })
        return whole(request.size)
      }).pipe(
        Effect.mapError(failed("The lead could not keep the content put.")),
      )
    const label = (owner: string, request: LeadPut) =>
      Effect.gen(function* () {
        const task =
          request.for?.kind === "carry" ? request.for.task : undefined
        if (task === undefined) return
        yield* withSqliteTransaction(
          database.db
            .insert(outerLeadCarryContent)
            .values({
              owner,
              address: request.address,
              task,
              putAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
            })
            .onConflictDoUpdate({
              target: [
                outerLeadCarryContent.owner,
                outerLeadCarryContent.address,
              ],
              set: {
                task,
                putAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
              },
            })
            .run(),
          database,
        )
      }).pipe(
        Effect.mapError(failed("The lead could not label the content put.")),
      )
    const put = (owner: string, request: LeadPut) =>
      Effect.gen(function* () {
        yield* label(owner, request)
        if (
          request.offset === 0 &&
          request.bytes.byteLength === 0 &&
          request.size > 0
        )
          return yield* oneAtATime(request.address, heldOf(owner, request))
        return request.offset === 0 &&
          request.bytes.byteLength === request.size &&
          request.size <= LEAD_MAX_CHUNK_BYTES
          ? yield* oneAtATime(request.address, putWhole(owner, request))
          : yield* oneAtATime(request.address, putPiece(owner, request))
      })
    const heldOf = (owner: string, request: LeadPut) =>
      Effect.gen(function* () {
        if ((yield* journalHeld(owner, [request.address])).size > 0)
          return whole(request.size)
        if (Option.isSome(yield* heldFor(owner, request.address)))
          return whole(request.size)
        const upload = yield* uploadOf(owner, request.address)
        const held =
          upload === undefined || upload.size !== request.size
            ? 0
            : Math.min(
                (yield* sizeOf(partOf(owner, request.address))) ?? 0,
                request.size,
              )
        return {
          outcome: "held",
          held,
          complete: false,
        } satisfies LeadPutAnswer
      }).pipe(Effect.mapError(failed("The lead could not read what it holds.")))
    const holderRows = (owner: string, addresses: ReadonlyArray<string>) =>
      database.db
        .select({ address: outerLeadContent.address })
        .from(outerLeadContentHolders)
        .innerJoin(
          outerLeadContent,
          eq(outerLeadContent.address, outerLeadContentHolders.address),
        )
        .where(
          and(
            eq(outerLeadContentHolders.owner, owner),
            inArray(outerLeadContentHolders.address, [...new Set(addresses)]),
            eq(outerLeadContent.complete, true),
          ),
        )
        .all()
    const get = (owner: string, request: LeadGet, uploadOnly = false) =>
      Effect.gen(function* () {
        const missing = {
          outcome: "missing",
          message: LEAD_HOLDS_NO_CONTENT,
        } satisfies LeadGetAnswer
        const lengthOf = (size: number) =>
          Math.max(
            0,
            Math.min(
              request.length ?? LEAD_MAX_CHUNK_BYTES,
              size - request.offset,
            ),
          )
        const content = (size: number, bytes: Uint8Array) =>
          ({
            outcome: "content",
            size,
            offset: request.offset,
            bytes,
          }) satisfies LeadGetAnswer
        if ((yield* holderRows(owner, [request.address])).length > 0) {
          const held = yield* rowOf(request.address)
          if (
            held?.complete === true &&
            (yield* sizeOf(fileOf(request.address))) === held.size
          ) {
            const length = lengthOf(held.size)
            const bytes =
              length === 0
                ? new Uint8Array()
                : yield* Effect.scoped(
                    Effect.gen(function* () {
                      const file = yield* fs.open(fileOf(request.address), {
                        flag: "r",
                      })
                      yield* file.seek(BigInt(request.offset), "start")
                      const read = yield* file.readAlloc(length)
                      return read._tag === "Some"
                        ? read.value
                        : new Uint8Array()
                    }),
                  )
            if (bytes.length === length) return content(held.size, bytes)
          }
        }
        if (uploadOnly) return missing
        if (
          (yield* journalHeld(owner, [request.address])).has(request.address)
        ) {
          const bytes = yield* readJournalBytes(request.address)
          if (Option.isSome(bytes))
            return content(
              bytes.value.length,
              bytes.value.slice(
                request.offset,
                request.offset + lengthOf(bytes.value.length),
              ),
            )
        }
        const owned = (yield* ownerHolds(owner, [request.address])).has(
          request.address,
        )
        const kept = owned
          ? yield* inFolderStore(request.address)
          : Option.none<number>()
        if (Option.isSome(kept) && Option.isSome(folderStore)) {
          const length = lengthOf(kept.value)
          const bytes =
            length === 0
              ? new Uint8Array()
              : yield* folderStore.value.readChunk({
                  address: request.address,
                  offset: request.offset,
                  maxBytes: length,
                })
          if (bytes.length === length) return content(kept.value, bytes)
        }
        return missing
      }).pipe(
        Effect.mapError(failed("The lead could not read the content asked.")),
      )
    const absent = (
      owner: string,
      addresses: ReadonlyArray<LeadContentAddress>,
    ) =>
      addresses.length === 0
        ? Effect.succeed([])
        : Effect.gen(function* () {
            const journal = yield* journalHeld(owner, addresses)
            const left = addresses.filter((address) => !journal.has(address))
            if (left.length === 0) return left
            const owned = yield* ownerHolds(owner, left)
            const absentHere: Array<LeadContentAddress> = []
            for (const address of left)
              if (
                !owned.has(address) ||
                Option.isNone(yield* presentSize(address))
              )
                absentHere.push(address)
            return absentHere
          }).pipe(
            Effect.mapError(
              failed("The lead's content store could not be read."),
            ),
          )
    const letGoOne = (owner: string, address: LeadContentAddress) =>
      oneAtATime(
        address,
        Effect.gen(function* () {
          if (!(yield* holds(owner, address))) return
          yield* letGo(owner, address)
          const others = yield* database.db
            .select({ address: outerLeadContentHolders.address })
            .from(outerLeadContentHolders)
            .where(eq(outerLeadContentHolders.address, address))
            .limit(1)
            .get()
          if (others === undefined) yield* forgetShared(address)
        }),
      )
    const journalTook = (
      owner: string,
      addresses: ReadonlyArray<LeadContentAddress>,
    ) =>
      Effect.gen(function* () {
        if (addresses.length === 0) return
        for (const address of yield* journalHeld(owner, addresses)) {
          yield* letGoOne(owner, address)
        }
      }).pipe(
        Effect.mapError(
          failed("The lead could not let go of content its Journal now holds."),
        ),
      )
    const adopt = (owner: string, address: LeadContentAddress) =>
      Effect.gen(function* () {
        if (Option.isNone(folderStore)) return false
        const store = folderStore.value
        const inStore = Effect.map(store.sizeOf(address), Option.isSome)
        if (yield* inStore) return true
        const held = yield* rowOf(address)
        if (
          (yield* holderRows(owner, [address])).length > 0 &&
          held?.complete === true &&
          (yield* sizeOf(fileOf(address))) === held.size
        ) {
          const stored = yield* oneAtATime(
            address,
            Effect.gen(function* () {
              const imported = yield* Effect.exit(
                store.importFile(fileOf(address)),
              )
              if (Exit.isSuccess(imported) && imported.value === address) {
                yield* sharedWithStore(address)
                return true
              }
              return false
            }),
          )
          if (stored) return true
          return yield* inStore
        }
        if (yield* inStore) return true
        if (!(yield* journalHeld(owner, [address])).has(address)) return false
        const bytes = yield* readJournalBytes(address)
        if (Option.isNone(bytes)) return false
        yield* store.receiveWhole(address, bytes.value)
        return true
      }).pipe(
        Effect.mapError(
          failed(
            "The lead could not bring content into this computer's Folder store.",
          ),
        ),
      )
    const holdVersion = (
      owner: string,
      version: {
        readonly root: string
        readonly parent: Option.Option<string>
      },
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(folderStore)) return 0
        const store = folderStore.value
        const parentHeld =
          Option.isSome(version.parent) &&
          (yield* store.has(version.parent.value)) &&
          (yield* ownerHolds(owner, [version.parent.value])).has(
            version.parent.value,
          )
        const addresses = [
          ...new Set(
            yield* store.versionObjects(
              version.root,
              parentHeld ? version.parent : Option.none(),
            ),
          ),
        ]
        yield* withSqliteTransaction(
          Effect.forEach(
            chunksOfAddresses(addresses),
            (chunk) =>
              database.db
                .insert(outerLeadContentHolders)
                .values(chunk.map((address) => ({ owner, address })))
                .onConflictDoNothing()
                .run(),
            { discard: true },
          ),
          database,
        )
        return addresses.length
      }).pipe(
        Effect.mapError(
          failed("The lead could not hold a Folder version for its owner."),
        ),
      )
    const holdAddresses = (
      owner: string,
      addresses: ReadonlyArray<LeadContentAddress>,
    ) =>
      Effect.gen(function* () {
        const unique = [...new Set(addresses)]
        if (unique.length === 0) return 0
        const held: Array<LeadContentAddress> = []
        for (const address of unique) {
          if (Option.isSome(yield* presentSize(address))) held.push(address)
        }
        if (held.length === 0) return 0
        yield* withSqliteTransaction(
          Effect.forEach(
            chunksOfAddresses(held),
            (chunk) =>
              database.db
                .insert(outerLeadContentHolders)
                .values(chunk.map((address) => ({ owner, address })))
                .onConflictDoNothing()
                .run(),
            { discard: true },
          ),
          database,
        )
        return held.length
      }).pipe(
        Effect.mapError(
          failed("The lead could not hold Folder content for its owner."),
        ),
      )
    const dropStaleUploads = Effect.gen(function* () {
      const root = path.join(folder, "uploads")
      if (!(yield* fs.exists(root))) return
      const now = yield* Clock.currentTimeMillis
      for (const owner of yield* fs.readDirectory(root))
        for (const name of yield* fs.readDirectory(path.join(root, owner))) {
          if (!name.endsWith(".part")) continue
          const info = yield* fs.stat(path.join(root, owner, name))
          const touched = Option.getOrElse(info.mtime, () => new Date(now))
          if (now - touched.getTime() < STALE_UPLOAD_MILLIS) continue
          yield* dropUpload(owner, `sha256:${name.slice(0, -".part".length)}`)
        }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "The lead could not remove uploads that were left unfinished.",
          { cause: Cause.pretty(cause) },
        ),
      ),
    )
    yield* Effect.forkScoped(
      Effect.repeat(
        dropStaleUploads,
        Schedule.spaced(STALE_UPLOAD_SWEEP_EVERY),
      ),
    )
    const keepMany: LeadContentApi["keepMany"] = (owner, contents) =>
      Effect.gen(function* () {
        if (contents.length === 0) return []
        const addresses = contents.map((one) => one.address)
        const journal = yield* journalHeld(owner, addresses)
        const holding = new Set(
          (yield* holderRows(owner, addresses)).map((row) => row.address),
        )
        const fresh = contents.filter(
          (one) =>
            !journal.has(one.address) &&
            !holding.has(one.address) &&
            addressOfBytes(one.bytes) === one.address,
        )
        yield* fs.makeDirectory(folder, { recursive: true })
        yield* Effect.forEach(
          fresh,
          (one) =>
            Effect.gen(function* () {
              const staged = stagedOf(one.address)
              yield* fs.writeFile(staged, one.bytes)
              yield* fs.rename(staged, fileOf(one.address))
            }),
          { concurrency: KEPT_FILES_AT_ONCE, discard: true },
        )
        if (fresh.length > 0)
          yield* withSqliteTransaction(
            Effect.gen(function* () {
              for (const one of fresh) {
                yield* database.db
                  .insert(outerLeadContent)
                  .values({
                    address: one.address,
                    size: one.bytes.byteLength,
                    complete: true,
                  })
                  .onConflictDoUpdate({
                    target: outerLeadContent.address,
                    set: { size: one.bytes.byteLength, complete: true },
                  })
                  .run()
                yield* database.db
                  .insert(outerLeadContentHolders)
                  .values({ owner, address: one.address })
                  .onConflictDoNothing()
                  .run()
              }
            }),
            database,
          )
        return [
          ...addresses.filter(
            (address) => journal.has(address) || holding.has(address),
          ),
          ...fresh.map((one) => one.address),
        ]
      }).pipe(
        Effect.mapError(failed("The lead could not keep the content sent.")),
      )
    const letGoOf = (
      owner: string,
      addresses: ReadonlyArray<LeadContentAddress>,
      labelledBy?: string,
    ) =>
      Effect.gen(function* () {
        for (const address of addresses) {
          if (labelledBy !== undefined) {
            const label = yield* database.db
              .select({ putAt: outerLeadCarryContent.putAt })
              .from(outerLeadCarryContent)
              .where(
                and(
                  eq(outerLeadCarryContent.owner, owner),
                  eq(outerLeadCarryContent.address, address),
                ),
              )
              .get()
            if (label !== undefined && label.putAt > labelledBy) continue
          }
          yield* letGoOne(owner, address)
          yield* dropUpload(owner, address)
          yield* withSqliteTransaction(
            database.db
              .delete(outerLeadCarryContent)
              .where(
                and(
                  eq(outerLeadCarryContent.owner, owner),
                  eq(outerLeadCarryContent.address, address),
                  labelledBy === undefined
                    ? undefined
                    : lte(outerLeadCarryContent.putAt, labelledBy),
                ),
              )
              .run(),
            database,
          )
        }
      }).pipe(
        Effect.mapError(
          failed(
            "The lead could not let go of content nothing names any more.",
          ),
        ),
      )
    const carryLabels = (owner: string, task: Option.Option<string>) =>
      database.db
        .select({
          address: outerLeadCarryContent.address,
          task: outerLeadCarryContent.task,
          putAt: outerLeadCarryContent.putAt,
        })
        .from(outerLeadCarryContent)
        .where(
          Option.isSome(task)
            ? and(
                eq(outerLeadCarryContent.owner, owner),
                eq(outerLeadCarryContent.task, task.value),
              )
            : eq(outerLeadCarryContent.owner, owner),
        )
        .all()
        .pipe(
          Effect.mapError(failed("The lead could not read its carry labels.")),
        )
    return LeadContent.of({
      put,
      get,
      getUpload: (owner, request) => get(owner, request, true),
      absent,
      journalTook,
      adopt,
      holdVersion,
      holdAddresses,
      keepMany,
      letGoOf,
      carryLabels,
    })
  }).pipe(Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer))),
)
