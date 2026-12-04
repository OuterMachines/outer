import type { FleetFactEnvelope } from "@outer/gate/contracts/fleet-fact"
import type {
  SpaceFolderError,
  SpaceFolderId,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { asc, eq } from "drizzle-orm"
import { FolderContentError } from "@outer/services/folder-content"
import { Effect, Layer, Option, Predicate, Schema } from "effect"
import { DISK_FULL_REASON, diskIsFull } from "#outer/database/disk-full"
import { outerFleetFactFrontierMembers } from "#outer/database/fleet-fact-schema"
import { FleetBlobPeerClient } from "#outer/fleet/blob-peer-client"
import { PeerDial } from "#outer/fleet/peer-dial"
import {
  journalSpaceScope,
  journalReadableRecordSchemaVersions,
} from "#outer/journal/entry"
import { readLatestSeatedEntries } from "#outer/journal/seated-stream"
import { readFolderEntries } from "#outer/folders/folder-stream"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  contentUnavailable,
  CarriedFolderEntry,
  FolderContentSources,
  type FolderContentObject,
  type FolderContentVersion,
} from "#outer/folders/folder-content-sources"
import {
  FOLDER_HEAD_ADVANCED,
  FOLDER_KIND_VERSION,
  FOLDER_REGISTERED,
  folderEntryManifest,
  folderEntryVersion,
} from "#outer/folders/folder-entry"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"

const folderEntries = (input: {
  readonly spaceId: string
  readonly folderId: string
}) =>
  Effect.gen(function* () {
    const entries = yield* readFolderEntries({
      database: yield* SqliteGatewayDatabase,
      spaceId: input.spaceId,
    })
    return entries.flatMap((entry) =>
      folderEntryVersion(entry)?.ref.folderId === input.folderId
        ? [
            {
              envelope: entry.envelope,
              manifestAddress: folderEntryManifest(entry),
            },
          ]
        : [],
    )
  })

export const folderHeadFrontiers = (spaceId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const heads = yield* readLatestSeatedEntries({
      database,
      scope: journalSpaceScope(spaceId),
      group: "folder",
      recordSchemaVersions: [FOLDER_REGISTERED, FOLDER_HEAD_ADVANCED].flatMap(
        (kind) =>
          journalReadableRecordSchemaVersions(kind, FOLDER_KIND_VERSION),
      ),
    })
    const frontiers = new Map<
      SpaceFolderId,
      { readonly frontierId: string; readonly factId: string }
    >()
    for (const head of heads) {
      if (folderEntryVersion(head) === null) continue
      const member = yield* database.db
        .select({ frontierId: outerFleetFactFrontierMembers.frontierId })
        .from(outerFleetFactFrontierMembers)
        .where(eq(outerFleetFactFrontierMembers.factId, head.entryId))
        .orderBy(asc(outerFleetFactFrontierMembers.frontierId))
        .limit(1)
        .get()
      if (member !== undefined)
        frontiers.set(
          yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(head.subject),
          { frontierId: member.frontierId, factId: head.entryId },
        )
    }
    return frontiers
  })

export const folderEntryForVersion = (input: {
  readonly spaceId: string
  readonly folderId: string
  readonly versionId: string
}) =>
  Effect.gen(function* () {
    const entries = yield* readFolderEntries({
      database: yield* SqliteGatewayDatabase,
      spaceId: input.spaceId,
    })
    return (
      entries.find((entry) => {
        const version = folderEntryVersion(entry)
        return (
          version?.ref.folderId === input.folderId &&
          version.ref.versionId === input.versionId
        )
      })?.envelope ?? null
    )
  })

const folderEntryForManifest = (input: {
  readonly spaceId: string
  readonly folderId: string
  readonly manifestAddress: string
}) =>
  folderEntries(input).pipe(
    Effect.map(
      (entries) =>
        entries.find((entry) => entry.manifestAddress === input.manifestAddress)
          ?.envelope ?? null,
    ),
  )

const notCopiedForDisk = (cause: unknown) =>
  contentUnavailable(
    `This version could not be copied to this computer: ${DISK_FULL_REASON}`,
    cause,
  )

const contentRefused = (cause: unknown) => {
  let current = cause
  for (let depth = 0; depth < 8; depth++) {
    if (
      current instanceof FolderContentError &&
      current.code === "content_invalid"
    )
      return true
    if (!Predicate.hasProperty(current, "cause")) return false
    current = current.cause
  }
  return false
}

const notCopiedForBadBytes = (cause: unknown) =>
  contentUnavailable(
    "The bytes a paired computer sent for this version did not match their digest, so they were refused.",
    cause,
  )

export const folderContentSourcesLayer = Layer.effect(
  FolderContentSources,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const blobs = yield* FleetBlobPeerClient
    const pairings = yield* OuterComputerPairingRepository
    const peerSource = (
      input: FolderContentVersion,
      entry: FleetFactEnvelope,
      pairId: string,
    ) =>
      blobs
        .openFolderPeer({
          pairId,
          owner: entry.payload.author.owner,
          entry,
        })
        .pipe(
          Effect.map((session) => {
            const stoppedOrFull = <A, E>(
              copying: Effect.Effect<A, E>,
            ): Effect.Effect<Option.Option<A>, SpaceFolderError> =>
              copying.pipe(
                Effect.map(Option.some),
                Effect.catch((cause) =>
                  diskIsFull(cause)
                    ? Effect.fail(notCopiedForDisk(cause))
                    : contentRefused(cause)
                      ? Effect.fail(notCopiedForBadBytes(cause))
                      : Effect.logInfo(
                          "A paired computer did not finish sending this version.",
                          { pairId, cause },
                        ).pipe(Effect.as(Option.none<A>())),
                ),
              )
            return {
              fetch: (objects: ReadonlyArray<FolderContentObject>) =>
                stoppedOrFull(session.fetch(objects, input.into)).pipe(
                  Effect.map(
                    Option.getOrElse((): ReadonlySet<string> => new Set()),
                  ),
                ),
              difference: (heldManifestAddress: string) =>
                stoppedOrFull(
                  session.difference(
                    input.manifestAddress,
                    heldManifestAddress,
                    input.into,
                  ),
                ),
            }
          }),
        )
    const activePeers = (
      preferPairId: string | null,
      authorComputerId: string | null,
    ) =>
      Effect.gen(function* () {
        const peerDial = yield* PeerDial
        const pairs = yield* pairings
          .listActivePairedComputers()
          .pipe(
            Effect.mapError((cause) =>
              contentUnavailable("Paired computers are unreadable.", cause),
            ),
          )
        const rank = (pair: (typeof pairs)[number]) => {
          const reachable = !peerDial.failing(pair.peer.computerId)
          if (pair.pairId === preferPairId && reachable) return 0
          if (pair.peer.computerId === authorComputerId && reachable) return 1
          return pair.pairId === preferPairId ? 2 : 3
        }
        return pairs
          .filter((pair) => pair.status === "active" && pair.revokedAt === null)
          .toSorted((left, right) => rank(left) - rank(right))
      })
    return FolderContentSources.of({
      open: (input) =>
        Effect.gen(function* () {
          const admitted = yield* folderEntryForManifest(input).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.mapError((cause) =>
              contentUnavailable(
                "The Folder entry naming this version is unreadable.",
                cause,
              ),
            ),
          )
          const entry = admitted ?? (yield* CarriedFolderEntry)
          if (entry === null)
            return yield* Effect.fail(
              contentUnavailable(
                `No admitted entry of Folder ${input.folderId} names manifest ${input.manifestAddress}.`,
              ),
            )
          const peers = yield* activePeers(
            input.preferPairId,
            entry.payload.author.computer.computerId,
          )
          const contentAwayReason = (computerId: string) => {
            const name =
              peers.find((pair) => pair.peer.computerId === computerId)?.peer
                .displayName ?? "another computer"
            return `This version is on ${name}, which is away; it can be read here once ${name} is back.`
          }
          const sources = peers.map((pair) =>
            peerSource(input, entry, pair.pairId),
          )
          const missing = (objects: ReadonlyArray<FolderContentObject>) =>
            Effect.filter(objects, (object) =>
              input.into.has(object.contentDigest).pipe(
                Effect.map((held) => !held),
                Effect.mapError((cause) =>
                  contentUnavailable(
                    "Folder content could not be inspected.",
                    cause,
                  ),
                ),
              ),
            )
          const fetch = (objects: ReadonlyArray<FolderContentObject>) =>
            Effect.gen(function* () {
              let pending = objects
              for (const source of sources) {
                if (pending.length === 0) return yield* Effect.void
                const opened = yield* source.pipe(Effect.option)
                if (Option.isNone(opened)) continue
                const delivered = yield* opened.value.fetch(pending)
                pending = yield* missing(
                  pending.filter(
                    (object) => !delivered.has(object.contentDigest),
                  ),
                )
              }
              if (pending.length > 0)
                return yield* Effect.fail(
                  contentUnavailable(
                    contentAwayReason(entry.payload.author.computer.computerId),
                  ),
                )
              return yield* Effect.void
            })
          const difference = (heldManifestAddress: string) =>
            Effect.gen(function* () {
              for (const source of sources) {
                const opened = yield* source.pipe(Effect.option)
                if (Option.isNone(opened)) continue
                const delivered =
                  yield* opened.value.difference(heldManifestAddress)
                if (Option.isSome(delivered)) return delivered
              }
              return Option.none<ReadonlySet<string>>()
            })
          return { fetch, difference }
        }),
      bundle: (input) =>
        Effect.gen(function* () {
          const admitted = yield* folderEntryForVersion(input).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.mapError((cause) =>
              contentUnavailable(
                "The Folder entry naming this version is unreadable.",
                cause,
              ),
            ),
          )
          const entry = admitted ?? (yield* CarriedFolderEntry)
          if (entry === null)
            return yield* Effect.fail(
              contentUnavailable(
                `No admitted entry of Folder ${input.folderId} names version ${input.versionId}.`,
              ),
            )
          const author = entry.payload.author
          const peers = (yield* activePeers(
            input.preferPairId,
            author.computer.computerId,
          )).map((pair) => pair.pairId)
          for (const pairId of peers) {
            const received = yield* Effect.gen(function* () {
              const session = yield* blobs.openFolderPeer({
                pairId,
                owner: author.owner,
                entry,
              })
              const bundle = yield* session.bundle(input.heldVersionId)
              yield* session.fetch([bundle], input.into)
              return (yield* input.into.has(bundle.contentDigest))
                ? bundle
                : null
            }).pipe(
              Effect.catch((cause) =>
                diskIsFull(cause)
                  ? Effect.fail(notCopiedForDisk(cause))
                  : Effect.logWarning(
                      "A paired computer could not bundle the Folder version",
                      { pairId, folderId: input.folderId, cause },
                    ).pipe(Effect.as(null)),
              ),
            )
            if (received !== null) return received
          }
          return yield* Effect.fail(
            contentUnavailable(
              `No peer this computer may read from bundled version ${input.versionId} of Folder ${input.folderId}.`,
            ),
          )
        }),
    })
  }),
)
