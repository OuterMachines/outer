import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import { FolderContentError } from "@outer/services/folder-content"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { FolderBundlePeerRequestSchema } from "@outer/gate/contracts/place-peer"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { ComputerServiceCalls } from "#outer/fleet/computer-services"
import * as Base64 from "effect/encoding/Base64"
import { Schema, Clock, Duration, Effect, Layer, Option, Scope } from "effect"
import { FolderArrivalDeadline } from "#outer/folders/folder-arrival-deadline"
import {
  BUNDLE_PIECE_BYTES,
  FolderContentSources,
} from "#outer/folders/folder-content-sources"
import { folderHeadWriterComputer } from "#outer/folders/folder-head-objects"
import { leadBundleChainForVersion } from "#outer/folders/lead-vcs-bundles"
import { LeadFeedMembers } from "#outer/lead/lead-feed-members"
import { LeadClients } from "#outer/lead/lead-client"
import { LEAD_HOLDS_NO_CONTENT, LeadContent } from "#outer/lead/lead-content"
import { LeadContentChannels } from "#outer/lead/lead-content-channels"
import { asLeadFolderContent } from "#outer/lead/lead-connection-parts"
import {
  FOLDER_OBJECTS_AT_ONCE,
  makeLeadContentPace,
} from "#outer/lead/lead-folder-puts"
import { outerLeadContentHolders } from "#outer/lead/lead-schema"
import { readSpaceIdentity } from "#outer/spaces/space-identity"

const contentUnavailable = (message: string, cause?: unknown) =>
  new SpaceFolderError({
    code: "provider_unavailable",
    message,
    ...(cause === undefined ? {} : { cause }),
  })

const BUNDLE_PIECE_ENCODED = 4 * Math.ceil(BUNDLE_PIECE_BYTES / 3)
const MAX_UNBOUNDED_CONTENT_BYTES = 1024 * 1024 * 1024

const isValidContentSize = (size: number, expected: number | null) =>
  Number.isSafeInteger(size) &&
  size >= 0 &&
  (expected !== null ? size === expected : size <= MAX_UNBOUNDED_CONTENT_BYTES)

const readBundlePiece = (data: string) =>
  Effect.gen(function* () {
    if (data.length > BUNDLE_PIECE_ENCODED)
      return yield* Effect.fail(
        contentUnavailable("The Folder bundle piece is too large."),
      )
    const bytes = yield* Effect.fromResult(Base64.decode(data))
    if (bytes.length > BUNDLE_PIECE_BYTES)
      return yield* Effect.fail(
        contentUnavailable("The Folder bundle piece is too large."),
      )
    return bytes
  })

const leadOwnerOf = (identity: {
  readonly ownerKind: string
  readonly ownerId: string
}): LeadOwner =>
  identity.ownerKind === "collective"
    ? { kind: "collective", collectiveContextId: identity.ownerId }
    : { kind: "context_identity", contextIdentityId: identity.ownerId }

const LEAD_NOT_REACHED =
  "The lead could not be reached to bring this version's files; this computer asks again each time something here reads, checks out or runs in the Folder, and once the lead is back."

type Brought = "brought" | "missing" | "unreached"

const ARRIVING_WAIT_MILLIS = 900_000
const ARRIVING_EVERY_MILLIS = 2_000
const RETRY_PEERS_EVERY_MILLIS = 30_000

const NOT_AT_LEAD =
  "This version's files have not reached the lead from the computer that wrote them, and the lead cannot give them; this computer asks again each time something here reads, checks out or runs in the Folder, and once the writer is back and has sent them."

const STILL_REACHING_LEAD =
  "This version's files are still arriving at the lead from the computer that wrote them, so they are not shown yet; a later read shows them."

export const leadFolderContentSourcesLayer = Layer.effect(
  FolderContentSources,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const clients = yield* LeadClients
    const members = yield* Effect.serviceOption(LeadFeedMembers)
    const pairs = yield* OuterComputerPairingRepository
    const calls = yield* ComputerServiceCalls
    const leadContent = yield* Effect.serviceOption(LeadContent)
    const contentChannels = yield* Effect.serviceOption(LeadContentChannels)
    const identity = yield* Effect.serviceOption(LocalComputerIdentity)
    const writerOfFolderHead = (ownerId: string, folderId: string) =>
      folderHeadWriterComputer(database, { owner: ownerId, folderId })
    const computerNameOf = (owner: LeadOwner, computerId: string | null) =>
      Effect.gen(function* () {
        if (computerId === null) return "the computer that wrote them"
        if (owner.kind !== "context_identity") return computerId
        const pair = yield* pairs
          .getPairedComputerByPeer({
            personId: owner.contextIdentityId,
            peerComputerId: computerId,
          })
          .pipe(Effect.orElseSucceed(() => null))
        return pair === null ? computerId : pair.peer.displayName
      })
    const paces = new Map<string, ReturnType<typeof makeLeadContentPace>>()
    const paceOf = (ownerId: string) => {
      const known = paces.get(ownerId)
      if (known !== undefined) return known
      const made = makeLeadContentPace()
      paces.set(ownerId, made)
      return made
    }
    const ownerOfSpace = (spaceId: string) =>
      readSpaceIdentity(database, spaceId).pipe(
        Effect.mapError((cause) =>
          contentUnavailable("This Space's owner could not be read.", cause),
        ),
        Effect.flatMap((identity) =>
          identity === undefined
            ? Effect.fail(
                contentUnavailable(
                  `Space ${spaceId} is not on this computer, so its Folder's files cannot be asked of its lead.`,
                ),
              )
            : Effect.succeed(leadOwnerOf(identity)),
        ),
      )
    return FolderContentSources.of({
      open: (input) =>
        Effect.gen(function* () {
          const owner = yield* ownerOfSpace(input.spaceId)
          const client = clients.of(owner)
          const here = yield* client.inProcess
          const keepsFiles = yield* client.keepsFiles
          const ownerId = leadOwnerId(owner)
          const remember = (address: string) =>
            database.db
              .insert(outerLeadContentHolders)
              .values({ owner: ownerId, address })
              .onConflictDoNothing()
              .run()
          const adoptHere = (address: string) =>
            Option.isNone(leadContent)
              ? Effect.succeed<Brought>("missing")
              : leadContent.value.adopt(ownerId, address).pipe(
                  Effect.map((done): Brought => (done ? "brought" : "missing")),
                  Effect.orElseSucceed((): Brought => "missing"),
                )
          const pace = paceOf(ownerId)
          const getPiece = (address: string, offset: number) =>
            Effect.suspend(() => {
              const length = pace.pieceBytes()
              return pace.inWindow(
                length,
                asLeadFolderContent(client.get({ address, offset, length })),
              )
            })
          const fetchFromLead = (
            address: string,
            expectedByteLength: number | null,
          ) =>
            Effect.scoped(
              Effect.gen(function* () {
                const first = yield* getPiece(address, 0)
                if (first.outcome !== "content")
                  return (
                    first.outcome === "missing" &&
                    first.message === LEAD_HOLDS_NO_CONTENT
                      ? "missing"
                      : "unreached"
                  ) satisfies Brought
                if (
                  !isValidContentSize(first.size, expectedByteLength) ||
                  first.bytes.length > first.size
                )
                  return "unreached" satisfies Brought
                const receiving = yield* input.into.receive({
                  contentDigest: address,
                  byteLength: first.size,
                })
                yield* receiving.append(first.bytes)
                let offset = first.bytes.length
                while (offset < first.size) {
                  const piece = yield* getPiece(address, offset)
                  if (
                    piece.outcome !== "content" ||
                    piece.bytes.length === 0 ||
                    offset + piece.bytes.length > first.size
                  )
                    return "unreached" satisfies Brought
                  yield* receiving.append(piece.bytes)
                  offset += piece.bytes.length
                }
                yield* receiving.commit
                yield* remember(address)
                return "brought" satisfies Brought
              }),
            ).pipe(
              Effect.catch((failed) =>
                Effect.logInfo(
                  "A Folder file could not be brought from the lead.",
                  { address, cause: failed.message },
                ).pipe(Effect.as("unreached" satisfies Brought)),
              ),
            )
          const fetchFromPeers = (
            address: string,
            expectedByteLength: number | null,
            sources: ReadonlyArray<string>,
            directOnly = false,
          ) =>
            Option.isNone(contentChannels)
              ? Effect.succeed<Brought>("unreached")
              : Effect.scoped(
                  Effect.gen(function* () {
                    const scope = yield* Effect.scope
                    let receiving:
                      | Effect.Success<ReturnType<typeof input.into.receive>>
                      | undefined
                    let expectedSize: number | undefined
                    let receivedBytes = 0
                    const got = yield* contentChannels.value.get(owner, {
                      folderId: input.folderId,
                      address,
                      offset: 0,
                      sources,
                      directOnly,
                      sized: (size) =>
                        !isValidContentSize(size, expectedByteLength) ||
                        receiving !== undefined
                          ? Effect.fail(
                              new FolderContentError({
                                code: "content_invalid",
                                message:
                                  "The Folder file size from another computer does not match.",
                                contentDigest: address,
                              }),
                            )
                          : input.into
                              .receive({
                                contentDigest: address,
                                byteLength: size,
                              })
                              .pipe(
                                Scope.provide(scope),
                                Effect.tap((opened) =>
                                  Effect.sync(() => {
                                    expectedSize = size
                                    receiving = opened
                                  }),
                                ),
                                Effect.asVoid,
                              ),
                      write: (bytes) => {
                        if (
                          receiving === undefined ||
                          expectedSize === undefined
                        )
                          return Effect.fail(
                            new FolderContentError({
                              code: "content_invalid",
                              message:
                                "Another computer sent Folder file bytes before its size.",
                              contentDigest: address,
                            }),
                          )
                        if (receivedBytes + bytes.length > expectedSize)
                          return Effect.fail(
                            new FolderContentError({
                              code: "content_invalid",
                              message:
                                "Another computer sent more bytes than declared for the Folder file.",
                              contentDigest: address,
                            }),
                          )
                        receivedBytes += bytes.length
                        return receiving.append(bytes)
                      },
                    })
                    if (got.outcome !== "content")
                      return (
                        got.reason === "not_held" ||
                        got.reason === "missing" ||
                        got.reason === "not_kept"
                          ? "missing"
                          : "unreached"
                      ) satisfies Brought
                    if (
                      receiving === undefined ||
                      expectedSize === undefined ||
                      receivedBytes !== expectedSize
                    )
                      return "unreached" satisfies Brought
                    yield* receiving.commit
                    yield* remember(address)
                    return "brought" satisfies Brought
                  }),
                ).pipe(
                  Effect.catch((failed) =>
                    Effect.logInfo(
                      "A Folder file could not be brought from another computer.",
                      { address, cause: failed.message },
                    ).pipe(Effect.as("unreached" satisfies Brought)),
                  ),
                )
          const fetch = (
            objects: ReadonlyArray<{
              readonly contentDigest: string
              readonly byteLength: number | null
            }>,
          ) =>
            Effect.gen(function* () {
              const startedAt = yield* Clock.currentTimeMillis
              const offline = Option.isSome(contentChannels)
                ? yield* contentChannels.value.offlineSources(
                    owner,
                    input.folderId,
                  )
                : undefined
              const locate = yield* Effect.cached(
                Effect.gen(function* () {
                  const selfId = Option.isNone(identity)
                    ? null
                    : yield* identity.value.current().pipe(
                        Effect.map((current) => current.computerId),
                        Effect.orElseSucceed(() => null),
                      )
                  const writerId = yield* writerOfFolderHead(
                    ownerId,
                    input.folderId,
                  )
                  const peers =
                    owner.kind === "context_identity"
                      ? (yield* pairs
                          .listActivePairedComputers({
                            personId: owner.contextIdentityId,
                          })
                          .pipe(Effect.orElseSucceed(() => [])))
                          .filter((pair) => pair.revokedAt === null)
                          .map((pair) => pair.peer.computerId)
                      : []
                  const active = Option.isNone(members)
                    ? []
                    : yield* members.value.now(owner).pipe(
                        Effect.map((view) => [...view.live.keys()]),
                        Effect.orElseSucceed(() => []),
                      )
                  const lead = yield* client.lead
                  const sources = [
                    ...new Set(
                      [writerId, lead, ...peers, ...active].filter(
                        (id): id is string =>
                          id !== null &&
                          id !== selfId &&
                          (!keepsFiles || id !== lead),
                      ),
                    ),
                  ]
                  return { writerId, selfId, sources }
                }),
              )
              let fromPeers = false
              let tryWriter = true
              const bringOne = (
                address: string,
                expectedByteLength: number | null,
                askPeers: boolean,
              ) =>
                Effect.gen(function* () {
                  const remoteLead = keepsFiles && !here
                  if ((yield* adoptHere(address)) === "brought")
                    return "brought" satisfies Brought
                  if (offline !== undefined) {
                    if (!offline.length) return "unreached" satisfies Brought
                    const peer = yield* fetchFromPeers(
                      address,
                      expectedByteLength,
                      offline,
                    )
                    if (peer === "brought") fromPeers = true
                    return peer
                  }
                  if (remoteLead && askPeers && tryWriter) {
                    const { writerId, sources } = yield* locate
                    if (writerId && sources.includes(writerId)) {
                      const peer = yield* fetchFromPeers(
                        address,
                        expectedByteLength,
                        [writerId],
                        true,
                      )
                      if (peer === "brought") {
                        fromPeers = true
                        return peer
                      }
                      if (peer === "unreached") tryWriter = false
                    }
                  }
                  const primary = remoteLead
                    ? yield* fetchFromLead(address, expectedByteLength)
                    : ("missing" as const)
                  if (primary === "brought" || !askPeers) return primary
                  const { sources } = yield* locate
                  if (sources.length === 0) return primary
                  const peer = yield* fetchFromPeers(
                    address,
                    expectedByteLength,
                    sources,
                  )
                  if (peer === "brought") fromPeers = true
                  return keepsFiles && peer !== "brought" ? primary : peer
                })
              const deadline = yield* FolderArrivalDeadline
              let cutShort = false
              const bring = (
                wanted: ReadonlyArray<{
                  readonly contentDigest: string
                  readonly byteLength: number | null
                }>,
                askPeers = false,
              ) =>
                Effect.forEach(
                  wanted,
                  (object) =>
                    bringOne(
                      object.contentDigest,
                      object.byteLength,
                      askPeers,
                    ).pipe(Effect.map((done) => [object, done] as const)),
                  { concurrency: FOLDER_OBJECTS_AT_ONCE },
                )
              let brought = yield* bring(objects, true)
              let arrived = brought.filter(
                ([, done]) => done === "brought",
              ).length
              const waitForArrival =
                keepsFiles && offline === undefined ? ARRIVING_WAIT_MILLIS : 0
              for (
                let waited = 0;
                waited < waitForArrival &&
                brought.some(([, done]) => done === "missing") &&
                !brought.some(([, done]) => done === "unreached");
                waited += ARRIVING_EVERY_MILLIS
              ) {
                if (
                  deadline !== null &&
                  (yield* Clock.currentTimeMillis) + ARRIVING_EVERY_MILLIS >
                    deadline
                ) {
                  cutShort = true
                  break
                }
                yield* Effect.sleep(Duration.millis(ARRIVING_EVERY_MILLIS))
                brought = yield* bring(
                  brought
                    .filter(([, done]) => done !== "brought")
                    .map(([object]) => object),
                  (waited + ARRIVING_EVERY_MILLIS) %
                    RETRY_PEERS_EVERY_MILLIS ===
                    0,
                )
                arrived += brought.filter(
                  ([, done]) => done === "brought",
                ).length
              }
              const left = brought.filter(([, done]) => done !== "brought")
              const unreached = left.some(([, done]) => done === "unreached")
              yield* Effect.logInfo(
                fromPeers
                  ? "Folder files were brought from another computer."
                  : here
                    ? "Folder files a follower put at this lead joined this computer's Folder store."
                    : "Folder files were brought from the lead.",
                {
                  code: "folder_content_brought",
                  spaceId: input.spaceId,
                  folderId: input.folderId,
                  fromPeers,
                  objects: arrived,
                  missing: left.length,
                  stillArriving: cutShort,
                  millis: (yield* Clock.currentTimeMillis) - startedAt,
                },
              )
              if (left.length && offline !== undefined)
                yield* Effect.fail(
                  contentUnavailable(
                    offline.length
                      ? "Waiting for a reachable address for an authorized copy of this Folder."
                      : "Reconnect to the lead or grant this computer offline access to this Folder.",
                  ),
                )
              if (left.length > 0 && !keepsFiles) {
                const { writerId, selfId, sources } = yield* locate
                const writerName = yield* computerNameOf(
                  owner,
                  writerId !== null && writerId !== selfId
                    ? writerId
                    : (sources[0] ?? null),
                )
                yield* Effect.fail(
                  contentUnavailable(
                    unreached
                      ? `This version's files are on ${writerName}, which is out of reach; they cannot reach this computer until ${writerName} is back.`
                      : `This version's files are not on ${writerName} or any computer in reach; this computer asks again each time something here reads, checks out or runs in the Folder.`,
                  ),
                )
              }
              if (left.length > 0)
                yield* Effect.fail(
                  contentUnavailable(
                    unreached
                      ? LEAD_NOT_REACHED
                      : cutShort
                        ? STILL_REACHING_LEAD
                        : NOT_AT_LEAD,
                  ),
                )
            })
          return {
            fetch,
            difference: () =>
              Effect.succeed(Option.none<ReadonlySet<string>>()),
          }
        }),
      bundleChain: (input) =>
        Effect.gen(function* () {
          const owner = yield* ownerOfSpace(input.spaceId)
          const ownerId = leadOwnerId(owner)
          const client = clients.of(owner)
          const keepsFiles = yield* client.keepsFiles
          const chainOption = yield* leadBundleChainForVersion(database, {
            folderId: input.folderId,
            targetVersionId: input.versionId,
            heldVersionId: input.heldVersionId,
          })
          if (Option.isNone(chainOption)) return Option.none()
          const chain = chainOption.value
          if (chain.length === 0) return Option.some([])
          const pace = paceOf(ownerId)
          const getPiece = (address: string, offset: number) =>
            Effect.suspend(() => {
              const length = pace.pieceBytes()
              return pace.inWindow(
                length,
                asLeadFolderContent(client.get({ address, offset, length })),
              )
            })
          const fetchAddressFromLead = (
            address: string,
            expectedByteLength: number,
          ) =>
            Effect.scoped(
              Effect.gen(function* () {
                const first = yield* getPiece(address, 0)
                if (first.outcome !== "content") return false
                if (
                  !isValidContentSize(first.size, expectedByteLength) ||
                  first.bytes.length > first.size
                )
                  return false
                const receiving = yield* input.into.receive({
                  contentDigest: address,
                  byteLength: first.size,
                })
                yield* receiving.append(first.bytes)
                let offset = first.bytes.length
                while (offset < first.size) {
                  const piece = yield* getPiece(address, offset)
                  if (
                    piece.outcome !== "content" ||
                    piece.bytes.length === 0 ||
                    offset + piece.bytes.length > first.size
                  )
                    return false
                  yield* receiving.append(piece.bytes)
                  offset += piece.bytes.length
                }
                yield* receiving.commit
                return true
              }),
            ).pipe(Effect.orElseSucceed(() => false))
          const fetchAddressFromChannel = (
            address: string,
            expectedByteLength: number,
            sources: ReadonlyArray<string>,
            directOnly = false,
          ) =>
            Option.isNone(contentChannels)
              ? Effect.succeed(false)
              : Effect.scoped(
                  Effect.gen(function* () {
                    const scope = yield* Effect.scope
                    let receiving:
                      | Effect.Success<ReturnType<typeof input.into.receive>>
                      | undefined
                    let expectedSize: number | undefined
                    let receivedBytes = 0
                    const got = yield* contentChannels.value.get(owner, {
                      folderId: input.folderId,
                      address,
                      offset: 0,
                      sources,
                      directOnly,
                      sized: (size) =>
                        !isValidContentSize(size, expectedByteLength) ||
                        receiving !== undefined
                          ? Effect.fail(
                              new FolderContentError({
                                code: "content_invalid",
                                message:
                                  "The Folder bundle size from another computer does not match.",
                                contentDigest: address,
                              }),
                            )
                          : input.into
                              .receive({
                                contentDigest: address,
                                byteLength: size,
                              })
                              .pipe(
                                Scope.provide(scope),
                                Effect.tap((opened) =>
                                  Effect.sync(() => {
                                    expectedSize = size
                                    receiving = opened
                                  }),
                                ),
                                Effect.asVoid,
                              ),
                      write: (bytes) => {
                        if (
                          receiving === undefined ||
                          expectedSize === undefined
                        )
                          return Effect.fail(
                            new FolderContentError({
                              code: "content_invalid",
                              message:
                                "Another computer sent Folder bundle bytes before its size.",
                              contentDigest: address,
                            }),
                          )
                        if (receivedBytes + bytes.length > expectedSize)
                          return Effect.fail(
                            new FolderContentError({
                              code: "content_invalid",
                              message:
                                "Another computer sent more bytes than declared for the Folder bundle.",
                              contentDigest: address,
                            }),
                          )
                        receivedBytes += bytes.length
                        return receiving.append(bytes)
                      },
                    })
                    if (
                      got.outcome !== "content" ||
                      receiving === undefined ||
                      expectedSize === undefined ||
                      receivedBytes !== expectedSize
                    )
                      return false
                    yield* receiving.commit
                    return true
                  }),
                ).pipe(Effect.orElseSucceed(() => false))

          const results: Array<{
            readonly versionId: string
            readonly contentDigest: string
            readonly byteLength: number
          }> = []
          const peerSources =
            owner.kind === "context_identity"
              ? (yield* pairs
                  .listActivePairedComputers({
                    personId: owner.contextIdentityId,
                  })
                  .pipe(Effect.orElseSucceed(() => [])))
                  .filter((pair) => pair.revokedAt === null)
                  .map((pair) => pair.peer.computerId)
              : []
          const leadId = yield* client.lead
          const selfId = Option.isNone(identity)
            ? null
            : yield* identity.value.current().pipe(
                Effect.map((current) => current.computerId),
                Effect.orElseSucceed(() => null),
              )
          const writer = yield* writerOfFolderHead(
            leadOwnerId(owner),
            input.folderId,
          )
          let preferWriter =
            keepsFiles &&
            writer !== null &&
            writer !== selfId &&
            writer !== leadId
          const offline = Option.isSome(contentChannels)
            ? yield* contentChannels.value.offlineSources(owner, input.folderId)
            : undefined
          const fallbackPeers =
            offline ?? peerSources.filter((id) => id !== leadId || !keepsFiles)
          for (const step of chain) {
            const address = step.bundle.address
            const already = yield* input.into
              .has(address)
              .pipe(Effect.orElseSucceed(() => false))
            if (!already) {
              let ok = false
              if (
                keepsFiles &&
                Option.isSome(leadContent) &&
                leadId !== null &&
                leadId === selfId
              ) {
                const adopted = yield* leadContent.value
                  .adopt(ownerId, address)
                  .pipe(Effect.orElseSucceed(() => false))
                if (adopted) {
                  ok = yield* input.into
                    .has(address)
                    .pipe(Effect.orElseSucceed(() => false))
                }
              }
              if (!ok && offline === undefined && preferWriter && writer) {
                ok = yield* fetchAddressFromChannel(
                  address,
                  step.bundle.byteLength,
                  [writer],
                  true,
                )
                if (!ok) preferWriter = false
              }
              if (!ok && offline === undefined && keepsFiles) {
                const leadChannelSources =
                  leadId !== null && leadId !== selfId ? [leadId] : []
                if (leadChannelSources.length > 0)
                  ok = yield* fetchAddressFromChannel(
                    address,
                    step.bundle.byteLength,
                    leadChannelSources,
                  )
                if (!ok)
                  ok = yield* fetchAddressFromLead(
                    address,
                    step.bundle.byteLength,
                  )
              }
              if (!ok && fallbackPeers.length > 0)
                ok = yield* fetchAddressFromChannel(
                  address,
                  step.bundle.byteLength,
                  fallbackPeers,
                )
              if (!ok) return Option.none()
            }
            results.push({
              versionId: step.versionId,
              contentDigest: address,
              byteLength: step.bundle.byteLength,
            })
          }
          return Option.some(results)
        }),
      bundle: (input) =>
        Effect.gen(function* () {
          const owner = yield* ownerOfSpace(input.spaceId)
          if (owner.kind !== "context_identity")
            return yield* Effect.fail(
              contentUnavailable(
                "Only a Folder's owner can bring its repository versions between computers.",
              ),
            )
          const personId = owner.contextIdentityId
          const request = yield* Schema.decodeUnknownEffect(
            FolderBundlePeerRequestSchema,
          )({
            spaceId: input.spaceId,
            folderId: input.folderId,
            versionId: input.versionId,
            heldVersionId: input.heldVersionId,
            offset: 0,
          }).pipe(
            Effect.mapError((cause) =>
              contentUnavailable(
                "The Folder version could not be identified.",
                cause,
              ),
            ),
          )
          const candidates = (yield* pairs.listActivePairedComputers({
            personId,
          }))
            .filter((pair) => pair.revokedAt === null)
            .sort(
              (a, b) =>
                Number(b.pairId === input.preferPairId) -
                Number(a.pairId === input.preferPairId),
            )
          const failures: Array<string> = []
          for (const { peer } of candidates) {
            const read = (offset: number) =>
              calls
                .ask({
                  personId,
                  computerId: peer.computerId,
                  computerName: peer.displayName,
                  service: "folder-bundle",
                  name: "folder-bundle.request",
                  value: { ...request, offset },
                  within: Duration.minutes(2),
                  lane: "bulk",
                  what: "Bringing the Folder version here",
                  cannot: "send Folder versions",
                  changes: false,
                })
                .pipe(
                  Effect.flatMap((reply) =>
                    reply.kind === "piece"
                      ? Effect.succeed(reply)
                      : Effect.fail(
                          contentUnavailable(
                            "The version is unavailable there.",
                          ),
                        ),
                  ),
                )
            const brought = yield* Effect.scoped(
              Effect.gen(function* () {
                const first = yield* read(0)
                const { contentDigest, byteLength } = first
                let bytes = yield* readBundlePiece(first.data)
                const bundle = { contentDigest, byteLength }
                if (yield* input.into.has(contentDigest)) return bundle
                const receiving = yield* input.into.receive(bundle)
                let offset = 0
                for (;;) {
                  if (
                    offset + bytes.length > byteLength ||
                    (bytes.length === 0 && offset < byteLength)
                  )
                    return yield* Effect.fail(
                      contentUnavailable(
                        "The Folder bundle changed or ended before the transfer finished.",
                      ),
                    )
                  yield* receiving.append(bytes)
                  offset += bytes.length
                  if (offset === byteLength) break
                  const piece = yield* read(offset)
                  if (
                    piece.contentDigest !== contentDigest ||
                    piece.byteLength !== byteLength
                  )
                    return yield* Effect.fail(
                      contentUnavailable(
                        "The Folder bundle changed during transfer.",
                      ),
                    )
                  bytes = yield* readBundlePiece(piece.data)
                }
                yield* receiving.commit
                return bundle
              }),
            ).pipe(Effect.result)
            if (brought._tag === "Success") return brought.success
            failures.push(`${peer.displayName}: ${brought.failure.message}`)
          }
          return yield* Effect.fail(
            contentUnavailable(
              [
                "No paired computer could send this Folder version.",
                ...failures,
              ].join(" "),
            ),
          )
        }),
    })
  }),
)
