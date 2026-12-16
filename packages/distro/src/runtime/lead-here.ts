import { FOLDER_CONTENT_NAMESPACE } from "@outer/services/folder-content"
import { personRef } from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  leadFolderOfHeadKey,
  leadOwnerId,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { outerJournalHolds, outerRecords } from "#outer/lead/records-schema"
import { and, eq, inArray, isNull } from "drizzle-orm"
import { Effect, FileSystem, Layer, Option, Path } from "effect"
import {
  COMPUTERS_SUBJECT,
  byComputerRevision,
  computerLeadPolicies,
  computerRemovedKind,
  computerLeadSettingsKind,
} from "#outer/computers/computer-journal"
import {
  checkedComputerProof,
  ComputerKeyService,
} from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { PeerDial } from "#outer/fleet/peer-dial"
import { CollectiveContextPersistenceRepository } from "#outer/database/collective-context-repository"
import {
  orderContextIdentityMembers,
  readContextIdentity,
} from "#outer/database/context-identity-repository"
import { makeTableReadCache } from "#outer/database/table-read-cache"
import { PersonMembers } from "#outer/fleet/person-members"
import { followFolderHeadObject } from "#outer/folders/folder-head-objects"
import { storedJournalContentBytes } from "#outer/journal/content-transfer"
import { isLeadBundleAddress } from "#outer/folders/lead-vcs-bundles"
import { makeFolderPeerAccess } from "#outer/folders/folder-peer-access"
import { openLeadFolderStore } from "#outer/lead/lead-folder-store"
import {
  LeadCallersHere,
  LeadContentHere,
  LeadHereError,
  LeadIdentitiesHere,
  LeadOpenTasksHere,
  LeadOwnersHere,
  LeadSettingsHere,
  type LeadPolicy,
  LeadWrittenHere,
} from "#outer/lead/lead-ports"
import { checkpointAt } from "#outer/lead/task-checkpoint"
import { queueCheckpoint } from "#outer/lead/task-checkpoint-store"
import { canonicalJson } from "@outer/utils/canonical-json"
import { outerJournalContent } from "#outer/lead/records-schema"
import { readJournalEntries } from "#outer/journal/record-reads"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { OuterUsersRepository } from "#outer/users/repository"

const HELD_OWNERS_KEPT = 256

const hereFailed = (message: string) => (cause: unknown) =>
  new LeadHereError({ message, cause })

export const leadOwnersHereLayer = Layer.effect(
  LeadOwnersHere,
  Effect.gen(function* () {
    const keys = yield* ComputerKeyService
    const users = yield* OuterUsersRepository
    const collectives = yield* CollectiveContextPersistenceRepository
    const members = yield* PersonMembers
    const held = yield* makeTableReadCache<boolean>({
      database: yield* SqliteGatewayDatabase,
      size: HELD_OWNERS_KEPT,
    })
    return LeadOwnersHere.of({
      holds: (owner) =>
        held.read(
          `${owner.kind}:${leadOwnerId(owner)}`,
          "",
          owner.kind === "context_identity"
            ? users
                .listHeldPersons()
                .pipe(Effect.map((ids) => ids.includes(leadOwnerId(owner))))
            : collectives.getCollective(owner).pipe(
                Effect.map((found) => found !== null),
                Effect.orElseSucceed(() => false),
              ),
        ),
      ownKey: keys.current().pipe(
        Effect.map((current) => ({
          computer: current.computer.computerId,
          keyId: current.computerKey.keyId,
          publicKeyMultibase: current.computerKey.publicKeyMultibase,
        })),
        Effect.mapError(
          (cause) =>
            new LeadHereError({
              message: `This computer's key could not be read: ${cause.message}`,
              cause,
            }),
        ),
      ),
      removedComputers: (owner) =>
        owner.kind === "context_identity"
          ? members.removedComputers(personRef(owner.contextIdentityId))
          : Effect.succeed<ReadonlyArray<string>>([]),
    })
  }),
)

export const leadIdentitiesHereLayer = Layer.effect(
  LeadIdentitiesHere,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const verifier = yield* FleetEd25519Verifier
    const keys = yield* ComputerKeyService
    return LeadIdentitiesHere.of({
      firstMember: (contextIdentityId) =>
        readContextIdentity(database, contextIdentityId).pipe(
          Effect.map((identity) =>
            Option.fromUndefinedOr(identity?.members[0]),
          ),
          Effect.mapError(
            (cause) =>
              new LeadHereError({
                message: "This computer could not read the person's members.",
                cause,
              }),
          ),
        ),
      verifiedMemberKey: (contextIdentityId, computer) =>
        Effect.gen(function* () {
          const identity = yield* readContextIdentity(
            database,
            contextIdentityId,
          )
          if (identity === null || identity.members.length === 0)
            return Option.none()
          const view = yield* contextMemberView({
            contextIdentityId,
            members: identity.members,
          }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
          const standing = view.standings.find(
            (one) =>
              one.until === null &&
              one.member.kind === "computer" &&
              one.member.computerId === computer,
          )
          return standing === undefined
            ? Option.none()
            : Option.some({
                keyId: standing.key.keyId,
                publicKeyMultibase: standing.key.publicKeyMultibase,
              })
        }).pipe(
          Effect.mapError(
            (cause) =>
              new LeadHereError({
                message: "This computer could not read the person's members.",
                cause,
              }),
          ),
        ),
      order: (input) =>
        Effect.gen(function* () {
          const own = (yield* keys.current().pipe(Effect.option)).pipe(
            Option.map((current) => current.computerKey.keyId),
          )
          return yield* orderContextIdentityMembers(database, verifier, {
            contextIdentityId: input.contextIdentityId,
            numbered: input.numbered,
            dropped: new Set(
              input.dropped
                .filter(
                  (record) =>
                    Option.isNone(own) || record.signerKeyId !== own.value,
                )
                .map((record) => record.signature),
            ),
          })
        }).pipe(
          Effect.asVoid,
          Effect.mapError(
            (cause) =>
              new LeadHereError({
                message:
                  "This computer could not put the person's members in the order of its copy of the feed.",
                cause,
              }),
          ),
        ),
    })
  }),
)

export const leadCallersHereLayer = Layer.effect(
  LeadCallersHere,
  Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    const peerDial = yield* PeerDial
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof checkedComputerProof>>
      >()
    return LeadCallersHere.of({
      renewed: (token) =>
        checkedComputerProof(token).pipe(
          Effect.provide(context),
          Effect.map((proof) =>
            proof === null
              ? Option.none()
              : Option.some({
                  computerPairId: proof.computerPairId,
                  computerId: proof.computerId,
                  expiresAt: proof.expiresAt,
                }),
          ),
          Effect.orElseSucceed(() => Option.none()),
        ),
      followed: ({ personId, computer }) =>
        pairings
          .getPairedComputerByPeer({ personId, peerComputerId: computer })
          .pipe(
            Effect.map((pair) =>
              pair === null ||
              pair.status !== "active" ||
              pair.revokedAt !== null
                ? Option.none()
                : Option.some({
                    identity: pair.peer,
                    computerKey: pair.peerKey,
                    recipientKey: pair.peerRecipientKey,
                    gatewayUrl: pair.peerGatewayUrl,
                  }),
            ),
            Effect.orElseSucceed(() => Option.none()),
          ),
      stillPaired: ({ computerPairId, computerId }) =>
        pairings.getPairedComputerByPairId(computerPairId).pipe(
          Effect.map(
            (pair) =>
              pair !== null &&
              pair.status === "active" &&
              pair.revokedAt === null &&
              pair.peer.computerId === computerId,
          ),
          Effect.orElseSucceed(() => false),
        ),
      heard: (computerPairId) =>
        peerDial.heardOnLink({ pairId: computerPairId }),
    })
  }),
)

export const leadWrittenHereLayer = Layer.effect(
  LeadWrittenHere,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return LeadWrittenHere.of({
      written: ({ owner, key }) => {
        const folderId = leadFolderOfHeadKey(key)
        return folderId === undefined
          ? Effect.void
          : followFolderHeadObject(database, { owner, folderId }).pipe(
              Effect.asVoid,
              Effect.catch((cause) =>
                Effect.logWarning(
                  "The lead could not move its own copy of a Folder's head to the head it took; it moves with the next change.",
                  { owner, key, cause: cause.message },
                ),
              ),
            )
      },
    })
  }),
)

export const leadContentHereLayer = Layer.effect(
  LeadContentHere,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const opened = yield* openLeadFolderStore
    const keys = yield* ComputerKeyService
    const maySend = yield* makeFolderPeerAccess(
      database,
      keys.current().pipe(
        Effect.map((current) => current.computer.computerId),
        Effect.option,
      ),
    )
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const roots = yield* resolveOuterRuntimeRoots
    const carryHostedRoot = path.join(roots.root, "carry", "hosted")
    const carryFileOf = (owner: string, address: string) =>
      path.join(carryHostedRoot, owner, address.slice("sha256:".length))
    const storeFailed = hereFailed(
      "This computer's Folder store could not be used.",
    )
    const carryFailed = hereFailed(
      "This computer's hosted carry content could not be read.",
    )
    return LeadContentHere.of({
      contentFolder: path.join(roots.root, "lead", "content"),
      carrySizeOf: (owner, address) =>
        Effect.gen(function* () {
          const file = carryFileOf(owner, address)
          if (!(yield* fs.exists(file))) return Option.none<number>()
          const info = yield* fs.stat(file)
          return Option.some(Number(info.size))
        }).pipe(Effect.mapError(carryFailed)),
      carryReadChunk: (input) =>
        Effect.scoped(
          Effect.gen(function* () {
            const file = yield* fs.open(
              carryFileOf(input.owner, input.address),
              { flag: "r" },
            )
            yield* file.seek(BigInt(input.offset), "start")
            const read = yield* file.readAlloc(input.maxBytes)
            return read._tag === "Some" ? read.value : new Uint8Array()
          }),
        ).pipe(Effect.mapError(carryFailed)),
      journalHeld: (owner, addresses) =>
        Effect.gen(function* () {
          const found = new Set<string>()
          if (addresses.length === 0) return found
          const rows = yield* database.db
            .select({
              digest: outerJournalContent.digest,
              scopeKind: outerJournalContent.scopeKind,
              scopeIdentityId: outerJournalContent.scopeIdentityId,
            })
            .from(outerJournalContent)
            .where(inArray(outerJournalContent.digest, [...addresses]))
            .all()
          for (const row of rows) {
            const ownedBy =
              row.scopeKind === "space"
                ? (yield* readSpaceIdentity(database, row.scopeIdentityId))
                    ?.ownerId
                : row.scopeIdentityId
            if (ownedBy === owner) found.add(row.digest)
          }
          return found
        }).pipe(
          Effect.mapError(
            hereFailed("This computer's Journal content could not be read."),
          ),
        ),
      journalBytes: (address) =>
        storedJournalContentBytes(database, address).pipe(
          Effect.map(Option.fromUndefinedOr),
          Effect.mapError(
            hereFailed("This computer's Journal content could not be read."),
          ),
        ),
      folders: Option.map(opened, (store) => ({
        maySend: (owner, address, folderId) =>
          maySend(store, owner, address, folderId),
        pathOf: store.pathOf,
        copyTo: (contentAddress: string, targetPath: string) =>
          store.objects
            .copyTo({
              namespace: FOLDER_CONTENT_NAMESPACE,
              contentAddress,
              targetPath,
            })
            .pipe(Effect.asVoid, Effect.mapError(storeFailed)),
        sizeOf: store.sizeOf,
        has: (address: string) =>
          store.content.has(address).pipe(Effect.mapError(storeFailed)),
        readChunk: (input: {
          readonly address: string
          readonly offset: number
          readonly maxBytes: number
        }) =>
          store.content
            .readChunk({
              contentDigest: input.address,
              offset: input.offset,
              maxBytes: input.maxBytes,
            })
            .pipe(Effect.mapError(storeFailed)),
        importFile: (file: string) =>
          store.content.importFile(file).pipe(
            Effect.map((stored) => stored.contentDigest),
            Effect.mapError(storeFailed),
          ),
        receiveWhole: (address: string, bytes: Uint8Array) =>
          store.content
            .receiveWhole([
              { contentDigest: address, bytes: Uint8Array.from(bytes) },
            ])
            .pipe(Effect.mapError(storeFailed)),
        versionObjects: (root: string, from: Option.Option<string>) =>
          isLeadBundleAddress(database, root).pipe(
            Effect.flatMap((isBundle) => {
              if (isBundle) {
                const objects: ReadonlyArray<string> = [root]
                return Effect.succeed(objects)
              }
              return (
                Option.isSome(from)
                  ? store.trees
                      .difference(from.value, root)
                      .pipe(
                        Effect.map((listed) => [
                          ...listed.trees,
                          ...listed.files,
                        ]),
                      )
                  : store.trees
                      .objectsOf(root)
                      .pipe(
                        Effect.map((listed) => [
                          root,
                          ...listed.trees,
                          ...listed.files.keys(),
                        ]),
                      )
              ).pipe(Effect.mapError(storeFailed))
            }),
          ),
      })),
    })
  }),
)

const DEFAULT_LEAD_POLICY: LeadPolicy = {
  keepsFiles: true,
  historyRevisions: null,
}

const unreadableLeadPolicy: LeadPolicy = {
  keepsFiles: false,
  historyRevisions: 0,
}

export const leadSettingsHereLayer = Layer.effect(
  LeadSettingsHere,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const keys = yield* ComputerKeyService
    const cache = yield* makeTableReadCache<ReadonlyMap<string, LeadPolicy>>({
      database,
      size: HELD_OWNERS_KEPT,
    })
    const policyForComputer = (owner: LeadOwner, computerId: string) =>
      owner.kind !== "context_identity"
        ? Effect.succeed(Option.none<LeadPolicy>())
        : cache
            .read(
              owner.contextIdentityId,
              "",
              readJournalEntries({
                database,
                scope: {
                  kind: "context",
                  context: personRef(owner.contextIdentityId),
                },
                groups: [computerLeadSettingsKind.group],
                subject: COMPUTERS_SUBJECT,
                recordSchemaVersions: [
                  ...computerLeadSettingsKind.recordSchemaVersions,
                  ...computerRemovedKind.recordSchemaVersions,
                ],
              }).pipe(
                Effect.flatMap((entries) =>
                  computerLeadPolicies(entries.toSorted(byComputerRevision)),
                ),
              ),
            )
            .pipe(
              Effect.map((policies) =>
                Option.fromNullishOr(policies.get(computerId)),
              ),
              Effect.catch((cause) =>
                Effect.logWarning(
                  "This computer could not read its lead settings. File storage is paused.",
                  { cause },
                ).pipe(Effect.as(Option.some(unreadableLeadPolicy))),
              ),
            )
    return LeadSettingsHere.of({
      policy: (owner) =>
        Effect.gen(function* () {
          const self = yield* keys.current().pipe(Effect.option)
          if (Option.isNone(self)) return unreadableLeadPolicy
          return Option.getOrElse(
            yield* policyForComputer(owner, self.value.computer.computerId),
            () => DEFAULT_LEAD_POLICY,
          )
        }),
      policyOf: policyForComputer,
    })
  }),
)

export const leadOpenTasksHereLayer = Layer.effect(
  LeadOpenTasksHere,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return LeadOpenTasksHere.of({
      checkpoint: (owner, revision, chain, computer) =>
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          yield* queueCheckpoint(
            database,
            id,
            { revision, chain },
            computer,
            null,
          )
          const manifest = yield* checkpointAt(database, id, revision, chain)
          return manifest === undefined ? null : canonicalJson(manifest)
        }).pipe(
          Effect.mapError(
            hereFailed(
              "The Task fingerprint for this snapshot could not be read.",
            ),
          ),
        ),
      taskDispositions: (owner, recordIds, cut) =>
        Effect.gen(function* () {
          const ownerId = leadOwnerId(owner)
          const dispositions = new Map<string, "confirmed" | "set_aside">()
          for (let at = 0; at < recordIds.length; at += 128) {
            const rows = yield* database.db
              .select({
                id: outerRecords.recordId,
                owner: outerRecords.owner,
                state: outerRecords.state,
                revision: outerRecords.revision,
              })
              .from(outerRecords)
              .leftJoin(
                outerJournalHolds,
                eq(outerJournalHolds.heldRecordId, outerRecords.recordId),
              )
              .where(
                and(
                  inArray(outerRecords.recordId, recordIds.slice(at, at + 128)),
                  isNull(outerJournalHolds.heldRecordId),
                ),
              )
              .all()
            for (const row of rows)
              if (
                row.owner === ownerId &&
                row.revision !== null &&
                row.revision <= cut &&
                row.state !== "pending"
              )
                dispositions.set(row.id, row.state)
          }
          return dispositions
        }).pipe(
          Effect.mapError(
            hereFailed(
              "This computer's applied Task dispositions could not be read.",
            ),
          ),
        ),
    })
  }),
)
