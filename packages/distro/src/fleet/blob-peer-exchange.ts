import {
  boundPluginStore,
  type PluginStoreBinding,
} from "#outer/plugins/loaded-plugins-service"
import {
  DELEGATED_TASK_COMMAND,
  DelegatedTaskCommandSchema,
  MEMBER_TURN_COMMAND,
  MemberTurnPayloadSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import { resolveDelegationRoute } from "#outer/spaces/subtree/delegated-task-command"
import {
  FLEET_PLUGIN_BUILD_LISTING_PATH,
  FLEET_PLUGIN_BUILD_READ_BYTES,
  type FleetFactSyncPluginBuildRequest,
  type FleetFactSyncPluginBuildResponse,
  FleetFactSyncMessageFileRequestSchema,
  type FleetFactSyncMessageFileRequest,
  FleetFactSyncMessageFileResponseSchema,
  FleetFactSyncFolderBundleRequestSchema,
  FleetFactSyncFolderBundleResponseSchema,
  FleetFactSyncFolderStreamRequestSchema,
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
  type FleetFactSyncMessageFileRange,
  type FleetFactSyncFolderBundleRequest,
  type FleetFactSyncFolderStreamRequest,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  fleetContentAbsentFrame,
  fleetContentEndFrame,
  fleetContentObjectFrame,
  fleetContentTreeEditFrame,
} from "@outer/gate/contracts/fleet-content-stream"
import { FLEET_BLOB_MAX_CHUNK_BYTES } from "@outer/gate/contracts/fleet-fact"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import type { FolderContentRef } from "@outer/services/folder-content"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { readJournalEntry } from "#outer/journal/seated-stream"
import {
  folderEntryManifest,
  folderEntryVersion,
} from "#outer/folders/folder-entry"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import {
  Cache,
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import {
  FleetPeerAuthority,
  FleetPeerAuthorityError,
} from "#outer/fleet/peer-authority"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { ContentObjects } from "#outer/content-objects/content-objects"
import { base64OfBytes } from "#outer/shared/base64"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { messageFileNamedByEntry } from "#outer/conversation/message-file-read"
import { uploadOfPart } from "#outer/conversation/turn-attachments"
import {
  commandRequestedKind,
  CommandRequestedSchema,
  personCommandRequestedKind,
} from "#outer/journal/command-kinds"
import { loadOutboxCommand } from "#outer/journal/command-outbox"
import type { JournalEntry } from "#outer/journal/entry"
import { memberTurnHolder } from "#outer/task/ingress/member-turn"
import {
  TASK_ASK_COMMAND,
  TASK_COMMAND_RELAY,
  TaskAskCommandSchema,
  TaskCommandRelayPayloadSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import * as Base64 from "effect/encoding/Base64"

export class FleetBlobPeerExchangeError extends Data.TaggedError(
  "FleetBlobPeerExchangeError",
)<{
  readonly code: "transfer_refused" | "content_unavailable"
  readonly message: string
  readonly cause?: FleetPeerAuthorityError
}> {}

const refuse = (message: string) =>
  Effect.fail(
    new FleetBlobPeerExchangeError({ code: "transfer_refused", message }),
  )

const CONTENT_STREAM_READ_BYTES = 1_048_576
const CONTENT_STREAM_OBJECTS_BETWEEN_CHECKS = 128
const CONTENT_STREAM_SMALL_OBJECT_BYTES = 65_536
const CONTENT_STREAM_READ_AHEAD = 16
const TREE_EDITS_FROM_BYTES = 65_536

const manifestKey = (folderId: string, manifestAddress: string) =>
  canonicalJson({ folderId, manifestAddress })

const makeFleetBlobPeerExchange = Effect.gen(function* () {
  const authority = yield* FleetPeerAuthority
  const database = yield* SqliteGatewayDatabase
  const folders = yield* SpaceFolderRuntimeService
  const transfers = yield* Semaphore.make(2)
  const objects = yield* ContentObjects
  const conversations = yield* ConversationReader
  const services = yield* Effect.context<PluginStoreBinding>()
  const memberTurns = yield* Effect.context<
    | Effect.Services<ReturnType<typeof memberTurnHolder>>
    | Effect.Services<ReturnType<typeof resolveDelegationRoute>>
  >()
  const digestsOfSignedMemberTurn = (
    entry: JournalEntry,
    current: {
      readonly target: { readonly computerId: string }
      readonly peerComputerId: string
    },
  ) =>
    Effect.gen(function* () {
      if (
        entry.kind !== personCommandRequestedKind.kind ||
        entry.admittedBy.computer.computerId !== current.target.computerId
      )
        return Option.none<ReadonlySet<string>>()
      const command = yield* loadOutboxCommand(database, entry.subject)
      if (
        command === null ||
        command.kind !== MEMBER_TURN_COMMAND ||
        command.sourceEntryId !== entry.entryId
      )
        return Option.none<ReadonlySet<string>>()
      const payload = yield* Schema.decodeUnknownEffect(
        MemberTurnPayloadSchema,
      )(command.payload)
      const holder = yield* memberTurnHolder(payload).pipe(
        Effect.provide(memberTurns),
      )
      return holder.computerId === current.peerComputerId
        ? Option.some<ReadonlySet<string>>(
            new Set(
              payload.turn.submission.parts.flatMap((part) =>
                Option.toArray(uploadOfPart(part)).map(
                  (upload) => upload.contentSha256,
                ),
              ),
            ),
          )
        : Option.none<ReadonlySet<string>>()
    })
  const digestsOfDelegatedFiles = (
    entry: JournalEntry,
    current: {
      readonly target: { readonly computerId: string }
      readonly peerComputerId: string
    },
  ) =>
    Effect.gen(function* () {
      if (
        entry.kind !== commandRequestedKind.kind ||
        entry.admittedBy.computer.computerId !== current.target.computerId
      )
        return Option.none<ReadonlySet<string>>()
      const requested = yield* Schema.decodeUnknownEffect(
        CommandRequestedSchema,
      )(entry.value)
      const command = yield* loadOutboxCommand(database, requested.commandId)
      if (
        command === null ||
        command.kind !== DELEGATED_TASK_COMMAND ||
        command.sourceEntryId !== entry.entryId
      )
        return Option.none<ReadonlySet<string>>()
      const payload = yield* Schema.decodeUnknownEffect(
        DelegatedTaskCommandSchema,
      )(command.payload)
      const route = yield* resolveDelegationRoute(payload.targetSpaceId).pipe(
        Effect.provide(memberTurns),
      )
      return route.kind === "remote" &&
        route.computer.computerId === current.peerComputerId
        ? Option.some<ReadonlySet<string>>(
            new Set(
              [
                ...(payload.fileHandoff ?? []).flatMap(
                  (handoff) => handoff.files,
                ),
                ...(payload.forwarded ?? []).flatMap((turn) => turn.files),
              ].map((file) => file.sha256),
            ),
          )
        : Option.none<ReadonlySet<string>>()
    })
  const digestsOfRelayedFiles = (
    entry: JournalEntry,
    current: {
      readonly target: { readonly computerId: string }
      readonly person: { readonly contextIdentityId: string }
    },
  ) =>
    Effect.gen(function* () {
      if (
        entry.kind !== personCommandRequestedKind.kind ||
        entry.admittedBy.computer.computerId !== current.target.computerId
      )
        return Option.none<ReadonlySet<string>>()
      const requested = yield* Schema.decodeUnknownEffect(
        CommandRequestedSchema,
      )(entry.value)
      const command = yield* loadOutboxCommand(database, requested.commandId)
      if (command === null || command.sourceEntryId !== entry.entryId)
        return Option.none<ReadonlySet<string>>()
      if (command.kind === TASK_COMMAND_RELAY) {
        const payload = yield* Schema.decodeUnknownEffect(
          TaskCommandRelayPayloadSchema,
        )(command.payload)
        return payload.person.contextIdentityId ===
          current.person.contextIdentityId &&
          payload.command.kind === "task.turn"
          ? Option.some<ReadonlySet<string>>(
              new Set(
                (payload.command.fromTask?.files ?? []).map(
                  (file) => file.sha256,
                ),
              ),
            )
          : Option.none<ReadonlySet<string>>()
      }
      if (command.kind !== TASK_ASK_COMMAND)
        return Option.none<ReadonlySet<string>>()
      const payload = yield* Schema.decodeUnknownEffect(TaskAskCommandSchema)(
        command.payload,
      )
      return payload.person.contextIdentityId ===
        current.person.contextIdentityId && payload.ask.kind === "graph"
        ? Option.some<ReadonlySet<string>>(
            new Set(
              (payload.ask.forwarded ?? []).flatMap((forwarded) =>
                forwarded.turns.flatMap((turn) =>
                  turn.files.map((file) => file.sha256),
                ),
              ),
            ),
          )
        : Option.none<ReadonlySet<string>>()
    })
  const readMessageFileRanges = (
    request: FleetFactSyncMessageFileRequest,
    current: {
      readonly target: { readonly computerId: string }
      readonly peerComputerId: string
      readonly person: { readonly contextIdentityId: string }
    },
  ) =>
    Effect.gen(function* () {
      const entry = yield* readJournalEntry({
        database,
        entryId: request.entryId,
      })
      if (entry === null)
        return yield* refuse("The named message entry is not held here.")
      const member = yield* digestsOfSignedMemberTurn(entry, current)
      const delegated = Option.isSome(member)
        ? member
        : yield* digestsOfDelegatedFiles(entry, current)
      const signed = Option.isSome(delegated)
        ? delegated
        : yield* digestsOfRelayedFiles(entry, current)
      const ranges: Array<FleetFactSyncMessageFileRange> = []
      let remaining = request.maxBytes
      for (const object of request.objects) {
        const named = Option.isSome(signed)
          ? signed.value.has(object.contentDigest)
          : Option.isSome(
              yield* messageFileNamedByEntry({
                reader: {
                  kind: "person",
                  personId: current.person.contextIdentityId,
                },
                entryId: entry.entryId,
                sha256: object.contentDigest,
              }).pipe(Effect.provideService(ConversationReader, conversations)),
            )
        if (!named)
          return yield* refuse(
            "A file's bytes are carried only for a turn this computer signed for the asking computer, or a message entry its person may read, that names the file.",
          )
        const held = yield* objects
          .stat(object.contentDigest)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(held)) {
          ranges.push({ kind: "absent", contentDigest: object.contentDigest })
          continue
        }
        const totalBytes = held.value.byteLength
        if (object.offset > totalBytes)
          return yield* refuse("The requested file range starts past its end.")
        if (remaining === 0 && totalBytes > object.offset) break
        const read = yield* objects
          .readRange({
            contentAddress: object.contentDigest,
            offset: object.offset,
            maxBytes: Math.min(remaining, totalBytes - object.offset),
          })
          .pipe(Effect.option)
        if (Option.isNone(read) || read.value.totalBytes !== totalBytes) {
          ranges.push({ kind: "absent", contentDigest: object.contentDigest })
          continue
        }
        const bytes = read.value.bytes
        remaining -= bytes.byteLength
        ranges.push({
          kind: "bytes",
          contentDigest: object.contentDigest,
          offset: object.offset,
          totalBytes,
          bytesBase64: base64OfBytes(bytes),
        })
      }
      return ranges
    })
  const manifestObjects = yield* Cache.makeWith(
    (key: string) =>
      Effect.gen(function* () {
        const { folderId, manifestAddress } = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Struct({
              folderId: SpaceFolderIdSchema,
              manifestAddress: Schema.String,
            }),
          ),
        )(key)
        const files = yield* folders.manifestFiles(folderId, manifestAddress)
        return new Map(
          files.map((file) => [file.contentDigest, file.byteLength] as const),
        )
      }),
    {
      capacity: 8,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) ? Duration.minutes(10) : Duration.zero,
    },
  )
  const folderEntry = (
    request: Pick<
      FleetFactSyncFolderStreamRequest,
      "entryId" | "space" | "family" | "author" | "streamId"
    >,
  ) =>
    Effect.gen(function* () {
      const entry = yield* readJournalEntry({
        database,
        entryId: request.entryId,
      })
      if (entry === null)
        return yield* refuse("The named Folder entry is not held here.")
      const payload = entry.envelope.payload
      const manifestAddress = folderEntryManifest(entry)
      const version = folderEntryVersion(entry)
      if (
        entry.group !== "folder" ||
        entry.scope.kind !== "space" ||
        entry.scope.space.spaceId !== request.space.spaceId ||
        payload.recordSchemaVersion !== request.family.recordSchemaVersion ||
        canonicalJson(payload.author) !== canonicalJson(request.author) ||
        payload.stream.streamId !== request.streamId ||
        version === null
      )
        return yield* refuse(
          "Folder object transfer requires the exact admitted Folder entry, its author, family and stream, and a version whose content Outer carries.",
        )
      return {
        entryId: request.entryId,
        folderId: version.ref.folderId,
        versionId: version.ref.versionId,
        manifestAddress,
      }
    })
  const objectLength = (
    version: Effect.Success<ReturnType<typeof folderEntry>>,
    bundles: ReadonlyArray<FolderContentRef>,
    contentDigest: string,
  ) =>
    Effect.gen(function* () {
      const bundled = bundles.find(
        (bundle) => bundle.contentDigest === contentDigest,
      )
      if (bundled !== undefined)
        return (yield* folders.bundles.has(contentDigest))
          ? { store: folders.bundles, totalBytes: bundled.byteLength }
          : null
      if (version.manifestAddress === null)
        return yield* refuse(
          "The requested object is not a bundle prepared for the named Folder version.",
        )
      if (!(yield* folders.content.has(contentDigest))) return null
      if (contentDigest === version.manifestAddress) {
        const totalBytes = yield* folders.contentByteLength(contentDigest)
        return totalBytes === null
          ? null
          : { store: folders.content, totalBytes }
      }
      const byteLength = (yield* Cache.get(
        manifestObjects,
        manifestKey(version.folderId, version.manifestAddress),
      )).get(contentDigest)
      if (byteLength === undefined)
        return yield* refuse(
          "The requested object is not part of the named Folder version.",
        )
      return { store: folders.content, totalBytes: byteLength }
    })
  const contentStreamObjects = (
    version: Effect.Success<ReturnType<typeof folderEntry>>,
    request: FleetFactSyncFolderStreamRequest,
  ) =>
    Effect.gen(function* () {
      if (request.want.kind === "objects")
        return {
          wanted: request.want.objects,
          bases: new Map<string, string>(),
        }
      if (version.manifestAddress === null)
        return yield* refuse(
          "Only a Folder version whose content Outer carries as a manifest has a difference to send.",
        )
      const { listed, bases } = yield* folders.manifestDifference(
        request.want.heldManifestAddress,
        version.manifestAddress,
      )
      const resume = request.want.resume
      const from = resume === null ? -1 : listed.indexOf(resume.contentDigest)
      return {
        wanted:
          resume === null || from === -1
            ? listed.map((contentDigest) => ({ contentDigest, offset: 0 }))
            : [
                resume,
                ...listed
                  .slice(from + 1)
                  .map((contentDigest) => ({ contentDigest, offset: 0 })),
              ],
        bases,
      }
    })
  const releasable = (current: { readonly validUntil: string }) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) =>
        new Date(now).toISOString() < current.validUntil
          ? Effect.void
          : refuse(
              "Current pairing, signed policy, ROOT, or author authority expired before the Folder content was released.",
            ),
      ),
    )
  return {
    readPluginBuildFile: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetFactSyncPluginBuildRequest
    }) =>
      transfers
        .withPermits(1)(
          Effect.gen(function* () {
            const request = input.request
            yield* authority.authorizeComputer({ auth: input.auth, request })
            const reply = (file: FleetFactSyncPluginBuildResponse["file"]) => ({
              protocolVersion: request.protocolVersion,
              exchangeId: request.exchangeId,
              sourceComputer: request.targetComputer,
              targetComputer: request.sourceComputer,
              file,
            })
            const store = yield* boundPluginStore.pipe(Effect.provide(services))
            const segments = request.path.split("/")
            if (
              request.path !== FLEET_PLUGIN_BUILD_LISTING_PATH &&
              segments.some(
                (segment) =>
                  segment === "" || segment === "." || segment === "..",
              )
            )
              return reply({ kind: "absent" })
            const held = yield* store.readBuildFile({
              checksum: request.checksum,
              path: request.path,
              offset: request.offset,
              maxBytes: FLEET_PLUGIN_BUILD_READ_BYTES,
            })
            return held === null
              ? reply({ kind: "absent" })
              : reply({
                  kind: "bytes",
                  offset: request.offset,
                  totalBytes: held.totalBytes,
                  executable: held.executable,
                  bytesBase64: Base64.encode(held.bytes),
                })
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof FleetBlobPeerExchangeError
              ? cause
              : new FleetBlobPeerExchangeError({
                  code: "transfer_refused",
                  message: "A plugin build's file could not be served.",
                }),
          ),
        ),
    readMessageFile: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetFactSyncMessageFileRequest
    }) =>
      transfers
        .withPermits(1)(
          Effect.gen(function* () {
            const request = yield* Schema.decodeUnknownEffect(
              FleetFactSyncMessageFileRequestSchema,
              { onExcessProperty: "error" },
            )(input.request)
            const current = yield* authority.authorizeComputer({
              auth: input.auth,
              request,
            })
            const ranges = yield* readMessageFileRanges(request, current)
            const response = yield* Schema.decodeUnknownEffect(
              FleetFactSyncMessageFileResponseSchema,
              { onExcessProperty: "error" },
            )({
              protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
              exchangeId: request.exchangeId,
              sourceComputer: current.target,
              targetComputer: request.sourceComputer,
              entryId: request.entryId,
              objects: ranges,
            })
            const latest = yield* authority.authorizeComputer({
              auth: input.auth,
              request,
            })
            if (
              latest.pairId !== current.pairId ||
              latest.peerComputerId !== current.peerComputerId
            )
              return yield* refuse(
                "The paired computer's authority changed before the file's bytes were released.",
              )
            return response
          }),
        )
        .pipe(
          Effect.timeout("30 seconds"),
          Effect.mapError((cause) =>
            cause instanceof FleetBlobPeerExchangeError
              ? cause
              : cause instanceof FleetPeerAuthorityError
                ? new FleetBlobPeerExchangeError({
                    code: "transfer_refused",
                    message: cause.message,
                    cause,
                  })
                : new FleetBlobPeerExchangeError({
                    code: "content_unavailable",
                    message: "The named file's bytes are unavailable.",
                  }),
          ),
        ),
    streamFolderContent: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetFactSyncFolderStreamRequest
    }) =>
      Effect.gen(function* () {
        const request = yield* Schema.decodeUnknownEffect(
          FleetFactSyncFolderStreamRequestSchema,
          { onExcessProperty: "error" },
        )(input.request)
        const authorized = authority
          .authorize({ auth: input.auth, request })
          .pipe(Effect.flatMap(releasable))
        yield* authorized
        const version = yield* folderEntry(request)
        const bundles = yield* folders.preparedBundles({
          folderId: version.folderId,
          versionId: version.versionId,
        })
        const { wanted, bases } = yield* contentStreamObjects(version, request)
        let sinceChecked = { bytes: 0, objects: 0 }
        const stillAuthorized = (bytes: number) =>
          Effect.suspend(() => {
            sinceChecked = {
              bytes: sinceChecked.bytes + bytes,
              objects: sinceChecked.objects + (bytes === 0 ? 1 : 0),
            }
            if (
              sinceChecked.bytes < FLEET_BLOB_MAX_CHUNK_BYTES &&
              sinceChecked.objects < CONTENT_STREAM_OBJECTS_BETWEEN_CHECKS
            )
              return Effect.void
            sinceChecked = { bytes: 0, objects: 0 }
            return authorized
          })
        const objectBytes = (object: {
          readonly contentDigest: string
          readonly offset: number
        }) =>
          Effect.gen(function* () {
            yield* stillAuthorized(0)
            const held = yield* objectLength(
              version,
              bundles,
              object.contentDigest,
            )
            if (held === null)
              return Stream.make(fleetContentAbsentFrame(object.contentDigest))
            if (object.offset > held.totalBytes)
              return yield* refuse(
                "The requested Folder content starts past its end.",
              )
            const header = fleetContentObjectFrame({
              contentDigest: object.contentDigest,
              totalBytes: held.totalBytes,
              offset: object.offset,
            })
            const base = bases.get(object.contentDigest)
            if (
              base !== undefined &&
              object.offset === 0 &&
              held.totalBytes >= TREE_EDITS_FROM_BYTES
            ) {
              const edits = yield* folders.treeEdits(base, object.contentDigest)
              if (edits.byteLength * 2 < held.totalBytes) {
                yield* stillAuthorized(edits.byteLength)
                return Stream.make(
                  fleetContentTreeEditFrame({
                    contentDigest: object.contentDigest,
                    baseDigest: base,
                    totalBytes: edits.byteLength,
                  }),
                  edits,
                )
              }
            }
            const left = held.totalBytes - object.offset
            if (left === 0) return Stream.make(header)
            if (left <= CONTENT_STREAM_SMALL_OBJECT_BYTES) {
              yield* stillAuthorized(left)
              const bytes = yield* held.store.readChunk({
                contentDigest: object.contentDigest,
                offset: object.offset,
                maxBytes: left,
              })
              if (bytes.byteLength !== left)
                return yield* refuse(
                  "The Folder content held here is shorter than its length.",
                )
              return Stream.make(header, bytes)
            }
            return Stream.concat(
              Stream.make(header),
              Stream.paginate(object.offset, (offset) => {
                const maxBytes = Math.min(
                  CONTENT_STREAM_READ_BYTES,
                  held.totalBytes - offset,
                )
                return offset >= held.totalBytes
                  ? Effect.succeed([[], Option.none()] as const)
                  : transfers
                      .withPermits(1)(
                        stillAuthorized(maxBytes).pipe(
                          Effect.andThen(
                            held.store.readChunk({
                              contentDigest: object.contentDigest,
                              offset,
                              maxBytes,
                            }),
                          ),
                        ),
                      )
                      .pipe(
                        Effect.map(
                          (bytes) =>
                            [
                              [bytes],
                              Option.some(offset + bytes.byteLength),
                            ] as const,
                        ),
                      )
              }),
            )
          })
        return Stream.fromIterable(wanted).pipe(
          Stream.mapEffect(objectBytes, {
            concurrency: CONTENT_STREAM_READ_AHEAD,
          }),
          Stream.flatten(),
          Stream.concat(Stream.make(fleetContentEndFrame())),
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof FleetBlobPeerExchangeError
            ? cause
            : cause instanceof FleetPeerAuthorityError
              ? new FleetBlobPeerExchangeError({
                  code: "transfer_refused",
                  message: cause.message,
                  cause,
                })
              : new FleetBlobPeerExchangeError({
                  code: "content_unavailable",
                  message:
                    "The exact authorized Folder content is unavailable.",
                }),
        ),
      ),
    prepareFolderBundle: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetFactSyncFolderBundleRequest
    }) =>
      transfers
        .withPermits(1)(
          Effect.gen(function* () {
            const request = yield* Schema.decodeUnknownEffect(
              FleetFactSyncFolderBundleRequestSchema,
              { onExcessProperty: "error" },
            )(input.request)
            const current = yield* authority.authorize({
              auth: input.auth,
              request,
            })
            const version = yield* folderEntry(request)
            if (version.manifestAddress !== null)
              return yield* refuse(
                "A Folder version whose content Outer carries as a manifest is read object by object, not as a bundle.",
              )
            const bundle = yield* folders.exportVersionBundle({
              folderId: version.folderId,
              versionId: version.versionId,
              heldVersionId: request.heldVersionId,
            })
            const response = yield* Schema.decodeUnknownEffect(
              FleetFactSyncFolderBundleResponseSchema,
              { onExcessProperty: "error" },
            )({
              protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
              exchangeId: request.exchangeId,
              sourceComputer: current.target,
              targetComputer: request.sourceComputer,
              entryId: request.entryId,
              contentDigest: bundle.contentDigest,
              byteLength: bundle.byteLength,
            })
            yield* releasable(current)
            return response
          }),
        )
        .pipe(
          Effect.timeout("60 seconds"),
          Effect.mapError((cause) =>
            cause instanceof FleetBlobPeerExchangeError
              ? cause
              : cause instanceof FleetPeerAuthorityError
                ? new FleetBlobPeerExchangeError({
                    code: "transfer_refused",
                    message: cause.message,
                    cause,
                  })
                : new FleetBlobPeerExchangeError({
                    code: "content_unavailable",
                    message:
                      "The named Folder version could not be bundled on this computer.",
                  }),
          ),
        ),
  }
})

export class FleetBlobPeerExchange extends Context.Service<
  FleetBlobPeerExchange,
  Effect.Success<typeof makeFleetBlobPeerExchange>
>()("@outer/distro/FleetBlobPeerExchange") {}

export const fleetBlobPeerExchangeLayer = Layer.effect(
  FleetBlobPeerExchange,
  makeFleetBlobPeerExchange,
)
