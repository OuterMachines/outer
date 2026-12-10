import {
  LEAD_MAX_CHUNK_BYTES,
  type LeadPut,
  type LeadPutAnswer,
} from "@outer/gate/contracts/lead-verbs"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { desc, eq } from "drizzle-orm"
import { Clock, Deferred, Effect, Option, Schema } from "effect"
import {
  outerSpaceFolderHeads,
  outerSpaceFolderVersions,
  outerSpaceFolders,
} from "#outer/database/space-folder-schema"
import {
  activeLeadBundleAddressesForOwner,
  isLeadBundleAddress,
} from "#outer/folders/lead-vcs-bundles"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { asLeadFolderContent } from "#outer/lead/lead-connection-parts"
import type { LeadFolderStore } from "#outer/lead/lead-folder-store"

export const FOLDER_OBJECTS_AT_ONCE = 16

type Putting<E> = (request: LeadPut) => Effect.Effect<LeadPutAnswer, E>

const waits = (why: string) => Option.some(why)

const RECENT_VERSIONS = 8

export const parentRootOfVersion = (
  database: SqliteGatewayDatabaseService,
  parentVersionId: string | null,
) =>
  Effect.gen(function* () {
    if (parentVersionId === null) return Option.none<string>()
    const parent = yield* database.db
      .select({ providerRef: outerSpaceFolderVersions.providerRefJson })
      .from(outerSpaceFolderVersions)
      .where(eq(outerSpaceFolderVersions.versionId, parentVersionId))
      .get()
    return parent === undefined
      ? Option.none<string>()
      : Option.map(
          decodeManagedRoot(parent.providerRef),
          (ref) => ref.manifestAddress,
        )
  })

const parentRootOf = (
  database: SqliteGatewayDatabaseService,
  folderId: string,
  root: string,
) =>
  Effect.gen(function* () {
    const recent = yield* database.db
      .select({
        parentVersionId: outerSpaceFolderVersions.parentVersionId,
        providerRef: outerSpaceFolderVersions.providerRefJson,
      })
      .from(outerSpaceFolderVersions)
      .where(eq(outerSpaceFolderVersions.folderId, folderId))
      .orderBy(desc(outerSpaceFolderVersions.createdAt))
      .limit(RECENT_VERSIONS)
      .all()
    const own = recent.find((row) =>
      Option.exists(
        decodeManagedRoot(row.providerRef),
        (ref) => ref.manifestAddress === root,
      ),
    )
    return own === undefined
      ? Option.none<string>()
      : yield* parentRootOfVersion(database, own.parentVersionId)
  })

const folderIdOfKey = (key: string) =>
  Option.fromNullishOr(/^folder\/(.+)\/head$/u.exec(key)?.[1])

const WINDOW_UNIT_BYTES = 16_384
const WINDOW_MIN_BYTES = 16_384
const WINDOW_START_BYTES = 262_144
const WINDOW_MAX_BYTES = 16_777_216
const QUEUE_TARGET_MILLIS = 200
const BASE_SPAN_MILLIS = 30_000
const BASE_SPANS_KEPT = 4
const CONFIRMED_KEPT = 200_000

const unitsOf = (bytes: number) =>
  Math.max(1, Math.ceil(bytes / WINDOW_UNIT_BYTES))

export const makeLeadContentPace = () => {
  let windowBytes = WINDOW_START_BYTES
  let inFlight = 0
  let loweredAt = Number.NEGATIVE_INFINITY
  const fastest: Array<{ readonly from: number; least: number }> = []
  const baseAfter = (now: number, millis: number) => {
    const newest = fastest.at(-1)
    if (newest === undefined || now - newest.from >= BASE_SPAN_MILLIS)
      fastest.push({ from: now, least: millis })
    else newest.least = Math.min(newest.least, millis)
    while (
      fastest.length > BASE_SPANS_KEPT ||
      now - (fastest[0]?.from ?? now) >= BASE_SPAN_MILLIS * BASE_SPANS_KEPT
    )
      fastest.shift()
    let base = millis
    for (const span of fastest) base = Math.min(base, span.least)
    return base
  }
  let changed = Deferred.makeUnsafe<void>()
  const changes = Effect.suspend(() => {
    const was = changed
    changed = Deferred.makeUnsafe<void>()
    return Deferred.succeed(was, undefined)
  })
  const pieceBytes = () =>
    Math.min(
      LEAD_MAX_CHUNK_BYTES,
      Math.max(WINDOW_MIN_BYTES, Math.floor(windowBytes / 4)),
    )
  const enter = (charge: number): Effect.Effect<void> =>
    Effect.suspend(() => {
      const waiting = changed
      if (inFlight > 0 && inFlight + charge > windowBytes)
        return Deferred.await(waiting).pipe(Effect.andThen(enter(charge)))
      inFlight += charge
      return Effect.void
    })
  const leave = (charge: number) =>
    Effect.suspend(() => {
      inFlight -= charge
      return changes
    })
  const answeredIn = (bytes: number, startedAt: number, now: number) =>
    Effect.suspend(() => {
      const before = windowBytes
      const millis = now - startedAt
      const base = baseAfter(now, millis)
      const target = Math.max(QUEUE_TARGET_MILLIS, base / 2)
      const queued = millis - base
      if (queued <= target)
        windowBytes = Math.min(WINDOW_MAX_BYTES, windowBytes + bytes)
      else if (queued > 2 * target && startedAt >= loweredAt) {
        windowBytes = Math.max(WINDOW_MIN_BYTES, Math.floor(windowBytes / 2))
        loweredAt = now
      }
      return windowBytes > before ? changes : Effect.void
    })
  const inWindow = <A, E>(bytes: number, sending: Effect.Effect<A, E>) =>
    Effect.uninterruptibleMask((restore) => {
      const charge = unitsOf(bytes) * WINDOW_UNIT_BYTES
      return restore(enter(charge)).pipe(
        Effect.andThen(
          restore(
            Effect.gen(function* () {
              const startedAt = yield* Clock.currentTimeMillis
              const answer = yield* sending
              if (bytes > 0)
                yield* answeredIn(
                  bytes,
                  startedAt,
                  yield* Clock.currentTimeMillis,
                )
              return answer
            }),
          ).pipe(Effect.ensuring(leave(charge))),
        ),
      )
    })
  return { pieceBytes, inWindow }
}

export const makeFolderClosurePuts = (
  store: LeadFolderStore,
  database: SqliteGatewayDatabaseService,
) => {
  const { pieceBytes, inWindow } = makeLeadContentPace()
  const confirmed = new Set<string>()
  const passed = new Set<string>()
  const passedBefore = (roots: Iterable<string>) =>
    Effect.sync(() => {
      for (const root of roots) {
        if (passed.size >= CONFIRMED_KEPT) passed.clear()
        passed.add(root)
      }
    })
  const putObject = <E>(
    putting: Putting<E>,
    address: string,
    unasked: boolean,
  ) =>
    Effect.gen(function* () {
      if (confirmed.has(address)) return Option.none<string>()
      const size = yield* store.sizeOf(address)
      if (Option.isNone(size))
        return waits(`this computer does not hold ${address}`)
      const put: Putting<E> = (request) =>
        inWindow(request.bytes.length, putting(request))
      const asked = !unasked || size.value > pieceBytes()
      let answer = yield* put({
        address,
        size: size.value,
        offset: 0,
        bytes: asked
          ? new Uint8Array()
          : yield* store.content.readChunk({
              contentDigest: address,
              offset: 0,
              maxBytes: pieceBytes(),
            }),
        for: { kind: "folder" },
      })
      let sent = asked ? -1 : 0
      for (;;) {
        if (answer.outcome === "refused") {
          if (answer.reason === "not_kept") return Option.none<string>()
          if (answer.reason !== "offset_mismatch" || answer.held === undefined)
            return waits(`${answer.reason}: ${answer.message}`)
        } else if (answer.complete) {
          if (confirmed.size >= CONFIRMED_KEPT) confirmed.clear()
          confirmed.add(address)
          return Option.none<string>()
        }
        const offset = answer.held ?? 0
        if (offset <= sent) return waits("the lead took none of the piece sent")
        sent = offset
        const bytes = yield* store.content.readChunk({
          contentDigest: address,
          offset,
          maxBytes: pieceBytes(),
        })
        answer = yield* put({
          address,
          size: size.value,
          offset,
          bytes,
          for: { kind: "folder" },
        })
      }
    })
  const heldAtLead = <E>(put: Putting<E>, address: string) =>
    Effect.gen(function* () {
      const size = yield* store.sizeOf(address)
      if (Option.isNone(size)) return false
      const answer = yield* put({
        address,
        size: size.value,
        offset: 0,
        bytes: new Uint8Array(),
        for: { kind: "folder" },
      })
      return (
        (answer.outcome === "held" && answer.complete) ||
        (answer.outcome === "refused" && answer.reason === "not_kept")
      )
    })
  const putClosure = <E>(putting: Putting<E>, key: string, root: string) =>
    Effect.gen(function* () {
      let sent = 0
      const put: Putting<E> = (request) => {
        sent += request.bytes.length
        return asLeadFolderContent(putting(request))
      }
      const again = passed.has(root)
      yield* passedBefore([root])
      if (!(yield* store.content.has(root)))
        return waits("this computer does not hold the Folder version's files")
      if (yield* heldAtLead(put, root)) return Option.none<string>()
      const startedAt = yield* Clock.currentTimeMillis
      if (yield* isLeadBundleAddress(database, root)) {
        const last = yield* putObject(put, root, true)
        if (Option.isNone(last)) {
          const bytes = Option.getOrElse(yield* store.sizeOf(root), () => 0)
          yield* Effect.logInfo(
            "A Folder version's VCS bundle reached the lead before its head write.",
            {
              code: "folder_bundle_put",
              root,
              bytes,
              sent,
              millis: (yield* Clock.currentTimeMillis) - startedAt,
            },
          )
        }
        return last
      }
      const parent = yield* Option.match(folderIdOfKey(key), {
        onNone: () => Effect.succeed(Option.none<string>()),
        onSome: (folderId) => parentRootOf(database, folderId, root),
      })
      const parentAtLead =
        Option.isSome(parent) &&
        (yield* store.content.has(parent.value)) &&
        (yield* heldAtLead(put, parent.value))
      const others =
        Option.isSome(parent) && parentAtLead
          ? yield* store.trees
              .difference(parent.value, root)
              .pipe(
                Effect.map((listed) => [
                  ...listed.trees.filter((tree) => tree !== root),
                  ...listed.files,
                ]),
              )
          : yield* store.trees
              .objectsOf(root)
              .pipe(
                Effect.map((listed) => [
                  ...listed.trees,
                  ...listed.files.keys(),
                ]),
              )
      const probed = !parentAtLead || again
      const outcomes = yield* Effect.forEach(
        others,
        (address) => putObject(put, address, !probed),
        { concurrency: FOLDER_OBJECTS_AT_ONCE },
      )
      const stopped = outcomes.find(Option.isSome)
      if (stopped !== undefined) return stopped
      const last = yield* putObject(put, root, true)
      if (Option.isNone(last)) {
        let bytes = 0
        for (const address of [...others, root])
          bytes += Option.getOrElse(yield* store.sizeOf(address), () => 0)
        yield* Effect.logInfo(
          "A Folder version's files reached the lead before its head write.",
          {
            code: "folder_content_put",
            root,
            objects: others.length + 1,
            bytes,
            sent,
            millis: (yield* Clock.currentTimeMillis) - startedAt,
          },
        )
      }
      return last
    })
  return {
    putClosure,
    passedBefore,
    holds: (root: string) => store.content.has(root),
    forget: Effect.sync(() => confirmed.clear()),
  }
}

const decodeManagedRoot = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.Literal("managed_file_tree_manifest"),
      manifestAddress: Schema.String,
    }),
  ),
)

export const folderHeadRootsOf = (
  database: SqliteGatewayDatabaseService,
  ownerId: string,
) =>
  Effect.gen(function* () {
    const rows = yield* database.db
      .select({
        folderId: outerSpaceFolderHeads.folderId,
        providerRef: outerSpaceFolderVersions.providerRefJson,
      })
      .from(outerSpaceFolderHeads)
      .innerJoin(
        outerSpaceFolderVersions,
        eq(outerSpaceFolderVersions.versionId, outerSpaceFolderHeads.versionId),
      )
      .innerJoin(
        outerSpaceFolders,
        eq(outerSpaceFolders.folderId, outerSpaceFolderHeads.folderId),
      )
      .innerJoin(
        outerUserSpaces,
        eq(outerUserSpaces.id, outerSpaceFolders.spaceId),
      )
      .where(eq(outerUserSpaces.ownerPrincipalId, ownerId))
      .all()
    const managed = rows.flatMap((row) =>
      Option.match(decodeManagedRoot(row.providerRef), {
        onNone: () => [],
        onSome: (ref) => [
          { folderId: row.folderId, root: ref.manifestAddress },
        ],
      }),
    )
    const bundles = (yield* activeLeadBundleAddressesForOwner(
      database,
      ownerId,
    )).map((entry) => ({ folderId: entry.folderId, root: entry.address }))
    return [...managed, ...bundles]
  })
