import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SpaceFolderVersionIdSchema,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import {
  SPACE_INSTRUCTIONS_PATH,
  SPACE_RULES_PATH,
} from "@outer/gate/contracts/space-rules"
import type { SpaceRulesChangeAuthor } from "@outer/gate/contracts/journal-command-kinds"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect"
import {
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  resolveCurrentTaskFleetSeatDecision,
  setAsideBy,
} from "#outer/fleet/task-seat-authority"
import { journalSpaceScope, type JournalEntry } from "#outer/journal/entry"
import { isSeatedKind, JournalKinds } from "#outer/journal/registry"
import {
  interpretSeatedStream,
  readSeatedStream,
} from "#outer/journal/seated-stream"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import {
  FOLDER_HEAD_ADVANCED,
  FOLDER_REGISTERED,
  FolderHeadAdvancedSchema,
  FolderRegisteredSchema,
} from "#outer/folders/folder-entry"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { foldFolderStream } from "#outer/folders/folder-stream"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { announceClashedFolderChange } from "#outer/folders/folder-merge-refusals"
import {
  SpaceRulesForward,
  type SpaceRulesForwardInput,
} from "#outer/spaces/space-rules-forward"
import * as Crypto from "@outer/utils/crypto"

class SpaceFolderSetAsideError extends Data.TaggedError(
  "SpaceFolderSetAsideError",
)<{ readonly message: string }> {}

type Folder = {
  readonly spaceId: string
  readonly folderId: string
  readonly owner: OwnerPrincipalRef
}

const makeSpaceFolderSetAside = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const kinds = yield* JournalKinds
  const local = yield* LocalComputerIdentity
  const folders = yield* SpaceFolderRepository
  const runtime = yield* SpaceFolderRuntimeService
  const forwarder = yield* SpaceRulesForward
  const crypto = yield* Crypto.Crypto
  const pairings = yield* OuterComputerPairingRepository
  const handled = yield* Ref.make<ReadonlySet<string>>(new Set())
  const seatedGroups = [
    ...new Set(kinds.kinds.filter(isSeatedKind).map((kind) => kind.group)),
  ]

  const folderPaths = database.db
    .select({
      spaceId: outerSpaceFolders.spaceId,
      folderId: outerSpaceFolders.folderId,
      ownerKind: outerUserSpaces.ownerPrincipalKind,
      ownerId: outerUserSpaces.ownerPrincipalId,
    })
    .from(outerSpaceFolders)
    .innerJoin(
      outerUserSpaces,
      eq(outerUserSpaces.id, outerSpaceFolders.spaceId),
    )
    .where(
      and(
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolders.status, "active"),
      ),
    )
    .pipe(
      Effect.map((rows) =>
        rows.flatMap(
          (row): ReadonlyArray<Folder> =>
            row.ownerKind === "collective"
              ? []
              : [
                  {
                    spaceId: row.spaceId,
                    folderId: row.folderId,
                    owner: {
                      kind: "context_identity",
                      contextIdentityId: row.ownerId,
                    },
                  },
                ],
        ),
      ),
    )

  const rulesOf = (versionId: string) =>
    database.db
      .select({
        digest: outerSpaceFolderVersions.rulesDigest,
        text: outerSpaceFolderVersions.rulesText,
      })
      .from(outerSpaceFolderVersions)
      .where(eq(outerSpaceFolderVersions.versionId, versionId))
      .get()
      .pipe(
        Effect.flatMap((row) =>
          row === undefined || row.text === null
            ? Effect.fail(
                new SpaceFolderSetAsideError({
                  message: `Version ${versionId} of the Space folder carries no rules on this computer yet.`,
                }),
              )
            : Effect.succeed({ digest: row.digest, text: row.text }),
        ),
      )

  const versionOf = (folderPath: Folder, versionId: string) =>
    Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(versionId).pipe(
      Effect.flatMap((id) => folders.getVersion(folderPath.owner, id)),
      Effect.mapError(
        () =>
          new SpaceFolderSetAsideError({
            message: `Version ${versionId} of the Space folder is not on this computer yet.`,
          }),
      ),
    )

  const headOf = (chain: ReadonlyArray<JournalEntry>) =>
    Effect.gen(function* () {
      for (const entry of chain.toReversed()) {
        if (entry.kind === FOLDER_HEAD_ADVANCED)
          return (yield* Schema.decodeUnknownEffect(FolderHeadAdvancedSchema)(
            entry.value,
          )).version.ref.versionId
        if (entry.kind === FOLDER_REGISTERED) {
          const registered = yield* Schema.decodeUnknownEffect(
            FolderRegisteredSchema,
          )(entry.value)
          if (registered.baseline !== null)
            return registered.baseline.ref.versionId
        }
      }
      return yield* new SpaceFolderSetAsideError({
        message: "The Space folder's stream names no head version.",
      })
    })

  const filesOf = (version: SpaceFolderVersion) =>
    runtime
      .spaceFolderManifest(version)
      .pipe(
        Effect.map(
          (listing) =>
            new Map(
              listing.entries.flatMap((entry) =>
                entry.kind === "file"
                  ? [[entry.path, entry.blobAddress] as const]
                  : [],
              ),
            ),
        ),
      )

  const changedPaths = (
    base: ReadonlyMap<string, string>,
    other: ReadonlyMap<string, string>,
  ) =>
    [...new Set([...base.keys(), ...other.keys()])].filter(
      (path) => base.get(path) !== other.get(path),
    )

  const contentOf = (version: SpaceFolderVersion, path: string) =>
    runtime
      .spaceFolderFile({ version, path })
      .pipe(Effect.map((file) => file?.content ?? null))

  const authorOf = (
    entry: JournalEntry,
    owner: OwnerPrincipalRef,
  ): SpaceRulesChangeAuthor =>
    entry.author.kind === "person" &&
    owner.kind === "context_identity" &&
    entry.author.person.contextIdentityId === owner.contextIdentityId
      ? { kind: "person", contextIdentityId: owner.contextIdentityId }
      : { kind: "system" }

  const markHandled = (versionId: string) =>
    Ref.update(handled, (known) => new Set([...known, versionId]))

  const keep = (input: {
    readonly folder: Folder
    readonly advanced: typeof FolderHeadAdvancedSchema.Type
    readonly holder: string
    readonly paths: ReadonlyArray<string>
  }) =>
    Effect.gen(function* () {
      const versionId = input.advanced.version.ref.versionId
      yield* markHandled(versionId)
      const taskId = input.advanced.settlement.taskId
      if (taskId === null) return
      yield* announceClashedFolderChange(database, {
        taskId,
        folderId: input.folder.folderId,
        versionId,
        computer: yield* pairedComputerName(pairings, input.holder),
        paths: input.paths,
      })
    })

  const committedVersion = (
    decision: Option.Option<{
      readonly kind: string
      readonly versionId?: string
    }>,
  ) =>
    Option.isSome(decision) &&
    decision.value.kind === "committed" &&
    decision.value.versionId !== undefined
      ? decision.value.versionId
      : undefined

  const replayFolder = (folderPath: Folder) =>
    Effect.gen(function* () {
      const me = (yield* local.current()).computerId
      const scope = journalSpaceScope(folderPath.spaceId)
      const current = yield* resolveCurrentTaskFleetSeatDecision(facts, {
        taskId: folderPath.folderId,
        objectFamily: "folder",
        scope,
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        inspectLifecycle: true,
      })
      if (setAsideBy(current, me) === undefined) return false
      const holder = current.seat.holderComputer.computerId
      const { chain, superseded } = interpretSeatedStream(
        yield* readSeatedStream({
          database,
          scope,
          groups: seatedGroups,
          subject: folderPath.folderId,
          readable: (group, version) =>
            kinds.find(group, version) !== undefined,
        }),
      )
      const known = yield* Ref.get(handled)
      const unsettled = (yield* Effect.forEach(
        superseded
          .filter(
            (entry) =>
              entry.kind === FOLDER_HEAD_ADVANCED &&
              entry.admittedBy.computer.computerId === me,
          )
          .toSorted(
            (left, right) =>
              (left.seat?.position ?? 0) - (right.seat?.position ?? 0),
          ),
        (entry) =>
          Schema.decodeUnknownEffect(FolderHeadAdvancedSchema)(
            entry.value,
          ).pipe(Effect.map((advanced) => ({ entry, advanced }))),
      )).filter(({ advanced }) => !known.has(advanced.version.ref.versionId))
      const late = yield* Effect.filter(unsettled, ({ advanced }) =>
        forwarder
          .replayed({
            spaceId: folderPath.spaceId,
            owner: folderPath.owner,
            replayOf: advanced.version.ref.versionId,
          })
          .pipe(
            Effect.tap((replayed) =>
              replayed
                ? markHandled(advanced.version.ref.versionId)
                : Effect.void,
            ),
            Effect.map((replayed) => !replayed),
          ),
      )
      if (late.length === 0) return false
      let headId: string = yield* headOf(chain)
      yield* withSqliteTransaction(
        foldFolderStream({ stream: chain, database }),
        database,
      )
      let keptNow = 0
      for (const { entry, advanced } of late) {
        if (
          advanced.settlement.taskId === null &&
          entry.author.kind !== "person"
        ) {
          yield* markHandled(advanced.version.ref.versionId)
          continue
        }
        const version = yield* versionOf(
          folderPath,
          advanced.version.ref.versionId,
        )
        const base = yield* versionOf(folderPath, advanced.expectedVersionId)
        const head = yield* versionOf(folderPath, headId)
        const [baseFiles, lateFiles, headFiles] = yield* Effect.all([
          filesOf(base),
          filesOf(version),
          filesOf(head),
        ])
        const changed = changedPaths(baseFiles, lateFiles)
        if (
          changed.every((path) => headFiles.get(path) === lateFiles.get(path))
        ) {
          yield* markHandled(version.ref.versionId)
          continue
        }
        const clashing = changed.filter(
          (path) =>
            headFiles.get(path) !== baseFiles.get(path) &&
            headFiles.get(path) !== lateFiles.get(path),
        )
        if (clashing.length === 0) {
          const replay: SpaceRulesForwardInput = {
            spaceId: folderPath.spaceId,
            owner: folderPath.owner,
            holder,
            author: authorOf(entry, folderPath.owner),
            text: (yield* rulesOf(
              changed.includes(SPACE_RULES_PATH)
                ? version.ref.versionId
                : headId,
            )).text,
            instructions: changed.includes(SPACE_INSTRUCTIONS_PATH)
              ? { content: yield* contentOf(version, SPACE_INSTRUCTIONS_PATH) }
              : null,
            files: yield* Effect.forEach(
              changed.filter(
                (path) =>
                  path !== SPACE_RULES_PATH && path !== SPACE_INSTRUCTIONS_PATH,
              ),
              (path) =>
                contentOf(version, path).pipe(
                  Effect.map((content) => ({ path, content })),
                ),
            ),
            base: { digest: (yield* rulesOf(headId)).digest },
            baseVersionId: headId,
            replayOf: version.ref.versionId,
          }
          const sent = yield* forwarder.forward(replay)
          if (Option.isNone(sent)) break
          const sentAs = committedVersion(sent)
          if (sentAs !== undefined) {
            headId = sentAs
            yield* markHandled(version.ref.versionId)
            continue
          }
          if (
            sent.value.kind === "refused" &&
            sent.value.code === "base_changed"
          )
            yield* new SpaceFolderSetAsideError({
              message: sent.value.message,
            })
        }
        yield* keep({
          folder: folderPath,
          advanced,
          holder,
          paths: clashing.length > 0 ? clashing : changed,
        })
        keptNow += 1
      }
      if (keptNow > 0)
        yield* Effect.logWarning(
          `This computer kept ${keptNow} changes it made to the folder of Space ${folderPath.spaceId} out of the folder after another computer took the Space over, because they clash with changes made there since.`,
          { spaceId: folderPath.spaceId, kept: keptNow },
        )
      return true
    }).pipe(Effect.provideService(Crypto.Crypto, crypto))

  const replay = Effect.gen(function* () {
    let owed = false
    const moved: Array<string> = []
    for (const folderPath of yield* folderPaths) {
      const folded = yield* replayFolder(folderPath).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            owed = true
          }).pipe(
            Effect.andThen(
              Effect.logWarning(
                "The changes this computer made to a Space folder after another computer took it over are replayed on a later round.",
                { spaceId: folderPath.spaceId, cause: Cause.pretty(cause) },
              ),
            ),
            Effect.as(true),
          ),
        ),
      )
      if (folded) moved.push(folderPath.spaceId)
    }
    return { owed, moved }
  })

  return { replay }
})

export class SpaceFolderSetAside extends Context.Service<
  SpaceFolderSetAside,
  Effect.Success<typeof makeSpaceFolderSetAside>
>()("@outer/distro/SpaceFolderSetAside") {}

export const spaceFolderSetAsideLayer = Layer.effect(
  SpaceFolderSetAside,
  makeSpaceFolderSetAside,
)
