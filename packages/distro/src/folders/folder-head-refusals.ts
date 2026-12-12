import {
  type LeadOwner,
  leadFolderHeadKey,
  leadFolderOfHeadKey,
  LeadFolderHeadValueSchema,
  leadOwnerId,
  leadSpaceOfRulesKey,
  leadSpaceRulesKey,
  LeadSpaceRulesValueSchema,
} from "@outer/gate/contracts/lead"
import { isTerminalTaskStatus, type TaskView } from "@outer/gate/contracts/task"
import {
  decodeSpaceRules,
  SPACE_RULES_PATH,
  spaceRulesText,
} from "@outer/gate/contracts/space-rules"
import {
  decodeSpaceFolderVersion,
  FolderCommitOperationIdSchema,
  folderTreeSymbolicLinkRefusal,
  folderTreeSymbolicLinkRefusalMessage,
  SpaceFolderError,
  SpaceFolderIdSchema,
  SpaceFolderReceiptIdSchema,
  SpaceFolderSpaceIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { folderTreeFoldingMessage } from "@outer/services/sandbox"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Cause, Clock, Effect, Option, Predicate, Schema, Struct } from "effect"
import * as BunCrypto from "#outer/crypto/platform/bun-crypto"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import {
  readJournalEntries,
  readJournalEntry,
} from "#outer/journal/record-reads"
import { openLeadFolderStore } from "#outer/lead/lead-folder-store"
import type { JournalEntry } from "#outer/journal/entry"
import type { JournalActor } from "@outer/gate/contracts/journal"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { canonicalJson } from "@outer/utils/canonical-json"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { outerLeadWriteOutbox, outerRecords } from "#outer/lead/records-schema"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import type {
  DroppedHeadWrite,
  RefusedHeadWrite,
  RefusedHeadWriteHandler,
  RefusedHeadWriteSettled,
} from "#outer/lead/refused-head-writes"
import {
  FOLDER_HEAD_ADVANCED,
  FolderHeadAdvancedSchema,
} from "#outer/folders/folder-entry"
import {
  followFolderHeadObject,
  readFolderHead,
} from "#outer/folders/folder-head-objects"
import {
  combineManagedFiles,
  holdsProtectedPaths,
  isProtectedHere,
} from "#outer/folders/native-managed-folder-provider"
import {
  JsonMergeClash,
  mergeJsonFileText,
  mergeSpaceRules,
} from "#outer/spaces/space-rules-merge"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  type DeclaredRoot,
  defaultRootFor,
  openDeclaredRoots,
} from "#outer/spaces/default-root"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { SpaceCallableActivationService } from "#outer/spaces/callable-activation-service"
import { raiseWhereHeld } from "#outer/task/core/raise-relay"
import { TaskQueryService } from "#outer/task/queries/service"
import { Journal } from "#outer/journal/journal"
import type { FolderContentStore } from "@outer/services/folder-content"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  commitManagedTree,
  manifestAddressOf,
} from "#outer/folders/space-folder-files"
import { spaceRulesObjectValue } from "#outer/spaces/space-rules-object"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import {
  LeadRecordSender,
  queueObjectWrite,
} from "#outer/lead/lead-record-sender"

const LINEAGE_STEPS_MAX = 100_000
const MERGE_TRIES_MAX = 24

const MAKER_STEPS_MAX = 64
const MERGE_DEADLINE_MILLIS = 600_000

const decodeHeadEntry = Schema.decodeUnknownOption(LeadFolderHeadValueSchema)
const decodeRulesValue = Schema.decodeUnknownOption(LeadSpaceRulesValueSchema)
const decodeHeadAdvanced = Schema.decodeUnknownOption(FolderHeadAdvancedSchema)
const decodeRulesJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Json),
)
const isJsonRecord = (
  value: Schema.Json | undefined,
): value is { readonly [key: string]: Schema.Json } =>
  Predicate.isObject(value) && !Array.isArray(value)
const folderIdOf = Schema.decodeUnknownOption(SpaceFolderIdSchema)
const versionIdOf = Schema.decodeUnknownOption(SpaceFolderVersionIdSchema)
const spaceIdOf = Schema.decodeUnknownOption(SpaceFolderSpaceIdSchema)

const settled: RefusedHeadWriteSettled = { kind: "settled" }
const waits = (why: string): RefusedHeadWriteSettled => ({
  kind: "waits",
  why,
})

const HEAD_MOVED_FIRST =
  "The folder's head moved after this merge read it; prepare it again."

function clashSummary(input: {
  readonly won: string
  readonly folderName?: string
  readonly paths: ReadonlyArray<string>
  readonly clashes: ReadonlyArray<string>
  readonly kept: string
}) {
  const files = input.paths.filter(
    (path) =>
      path !== SPACE_RULES_PATH &&
      !input.clashes.some((clash) => clash.startsWith(`${path}: `)),
  )
  const parts = [
    ...(input.clashes.length > 0
      ? [`the same settings (${input.clashes.join("; ")})`]
      : []),
    ...(files.length > 0 ? [`the same files (${files.join(", ")})`] : []),
  ]
  const what =
    parts.length > 0
      ? parts.join(" and ")
      : `the same files (${input.paths.join(", ")})`
  if (input.folderName)
    return `${input.won} also changed ${what} in ${input.folderName}. The host accepted its version. Open this Folder on the computer where you made the other edit and choose Review copies to compare both versions.`
  return `${input.won} changed ${what} first. The host accepted its version. This computer kept your change as version ${input.kept} outside the Folder.`
}

export const folderHeadRefusals = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const repository = yield* SpaceFolderRepository
  const runtime = yield* SpaceFolderRuntimeService
  const clients = yield* LeadClients
  const signer = yield* LeadSigner
  const sender = yield* LeadRecordSender
  const store = yield* openLeadFolderStore
  const queries = yield* Effect.serviceOption(TaskQueryService)
  const rulesStore = yield* SpaceRulesStore
  const raiseContext = yield* Effect.context<Journal | SqliteGatewayDatabase>()
  type MakerNotice = {
    readonly producerTaskId: string | undefined
    readonly spaceId: string | null
    readonly owner: LeadOwner
    readonly summary: string
    readonly key: string
  }
  const openMaker = (taskId: string) =>
    Effect.gen(function* () {
      if (Option.isNone(queries)) return Option.none<TaskView>()
      let next: string | undefined = taskId
      for (let step = 0; next !== undefined && step < MAKER_STEPS_MAX; step++) {
        const task = yield* queries.value.getTask(next)
        if (Option.isNone(task)) return Option.none<TaskView>()
        if (!isTerminalTaskStatus(task.value.status)) return task
        next = parentTaskIdOf(task.value)
      }
      return Option.none<TaskView>()
    })
  const conversationOf = (spaceId: string, owner: LeadOwner) =>
    Effect.gen(function* () {
      const conversation =
        owner.kind === "context_identity"
          ? yield* defaultRootFor({
              spaceId,
              viewer: owner.contextIdentityId,
            }).pipe(
              Effect.provideService(SpaceRulesStore, rulesStore),
              Effect.orElseSucceed(() => Option.none<DeclaredRoot>()),
            )
          : Option.none<DeclaredRoot>()
      if (Option.isSome(conversation)) return conversation.value
      return (yield* openDeclaredRoots(spaceId)).find(
        (root) => root.declaration.withoutGoal === true,
      )
    })
  const noticeTo = (input: MakerNotice) =>
    Effect.gen(function* () {
      const taskId = input.producerTaskId
      const maker =
        taskId === undefined
          ? Option.none<TaskView>()
          : yield* openMaker(taskId)
      const raiser = Option.isSome(maker)
        ? maker.value
        : input.spaceId === null
          ? undefined
          : yield* conversationOf(input.spaceId, input.owner)
      if (raiser !== undefined)
        yield* raiseWhereHeld({
          raiser,
          summary: input.summary,
          key: input.key,
        })
    }).pipe(Effect.provide(raiseContext), Effect.provide(BunCrypto.layer))
  const tellMaker = (input: MakerNotice) =>
    noticeTo(input).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "Whoever made a Folder change that could not be merged again was not told.",
              { key: input.key, cause: Cause.pretty(cause) },
            ),
      ),
    )
  const toldWith = <A, E, R>(
    change: Effect.Effect<A, E, R>,
    notice: MakerNotice,
  ) =>
    withSqliteTransaction(
      change.pipe(Effect.andThen(noticeTo(notice))),
      database,
    ).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : withSqliteTransaction(change, database).pipe(
              Effect.andThen(
                Effect.logWarning(
                  "Whoever made a change this computer could not send to its lead was not told.",
                  { key: notice.key, cause: Cause.pretty(cause) },
                ),
              ),
            ),
      ),
    )
  const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
  const activation = yield* Effect.serviceOption(SpaceCallableActivationService)
  const computerThatWon = (entryId: string, owner: LeadOwner) =>
    Effect.gen(function* () {
      const row = yield* database.db
        .select({ computer: outerRecords.authorComputerId })
        .from(outerRecords)
        .where(eq(outerRecords.recordId, entryId))
        .get()
      if (row === undefined) return "another of your computers"
      const pair =
        Option.isSome(pairings) && owner.kind === "context_identity"
          ? yield* pairings.value.getPairedComputerByPeer({
              personId: owner.contextIdentityId,
              peerComputerId: row.computer,
            })
          : null
      return pair === null ? `computer ${row.computer}` : pair.peer.displayName
    }).pipe(Effect.orElseSucceed(() => "another of your computers"))
  const firstRefusedAt = new Map<string, number>()
  const toldWinnerAsleep = new Set<string>()
  const announcedBy = (entryId: string) =>
    readJournalEntry({ database, entryId }).pipe(
      Effect.map((entry) =>
        entry === null || entry.kind !== FOLDER_HEAD_ADVANCED
          ? Option.none()
          : Option.map(decodeHeadAdvanced(entry.value), (value) => ({
              entry,
              value,
            })),
      ),
      Effect.orElseSucceed(() => Option.none()),
    )
  const parentOf = (versionId: string) =>
    database.db
      .select({ parent: outerSpaceFolderVersions.parentVersionId })
      .from(outerSpaceFolderVersions)
      .where(eq(outerSpaceFolderVersions.versionId, versionId))
      .get()
      .pipe(Effect.map((row) => row?.parent ?? null))
  const lineageAuthors = (input: {
    readonly announced: JournalEntry
    readonly folderId: string
    readonly head: string
    readonly base: string
  }) =>
    Effect.gen(function* () {
      const announced = new Map<
        string,
        {
          readonly author: JournalActor
          readonly producerTaskId: string | null
        }
      >()
      for (const entry of yield* readJournalEntries({
        database,
        scope: input.announced.scope,
        groups: [input.announced.group],
        subject: input.folderId,
      })) {
        if (entry.kind !== FOLDER_HEAD_ADVANCED) continue
        const value = decodeHeadAdvanced(entry.value)
        if (Option.isSome(value))
          announced.set(value.value.version.ref.versionId, {
            author: entry.author,
            producerTaskId: value.value.version.producerTaskId,
          })
      }
      const authors: Array<{
        readonly author: JournalActor
        readonly producerTaskId: string | null
      }> = []
      let at: string | null = input.head
      for (
        let step = 0;
        at !== null && at !== input.base && step < LINEAGE_STEPS_MAX;
        step++
      ) {
        const made = announced.get(at)
        if (made === undefined) return Option.none<typeof authors>()
        authors.push(made)
        at = yield* parentOf(at)
      }
      return at === input.base ? Option.some(authors) : Option.none()
    }).pipe(Effect.orElseSucceed(() => Option.none()))
  const rulesTextOf = (versionId: string) =>
    database.db
      .select({ text: outerSpaceFolderVersions.rulesText })
      .from(outerSpaceFolderVersions)
      .where(eq(outerSpaceFolderVersions.versionId, versionId))
      .get()
      .pipe(Effect.map((row) => row?.text ?? null))
  const withoutAdmission = (text: string) =>
    decodeRulesJson(text).pipe(
      Effect.map((rules) =>
        isJsonRecord(rules) && isJsonRecord(rules.policies)
          ? canonicalJson([
              Struct.omit(rules, ["policies"]),
              Struct.omit(rules.policies, ["callableAdmission"]),
            ])
          : canonicalJson(rules),
      ),
    )
  const outerAdmissionOnly = (input: {
    readonly announced: JournalEntry
    readonly folderId: string
    readonly localHead: string
    readonly base: string
    readonly originalRoot: string
    readonly proposalRoot: string
  }) =>
    Effect.gen(function* () {
      if (Option.isNone(store)) return false
      const authors = yield* lineageAuthors({
        announced: input.announced,
        folderId: input.folderId,
        head: input.localHead,
        base: input.base,
      })
      if (
        Option.isNone(authors) ||
        authors.value.length === 0 ||
        authors.value.some(
          (made) =>
            made.author.kind !== "runtime" || made.producerTaskId !== null,
        )
      )
        return false
      const changed = yield* store.value.trees.diff(
        input.originalRoot,
        input.proposalRoot,
      )
      if (changed.some((change) => change.path !== SPACE_RULES_PATH))
        return false
      const [before, after] = yield* Effect.all([
        rulesTextOf(input.base),
        rulesTextOf(input.localHead),
      ])
      if (before === null || after === null) return false
      return (
        (yield* withoutAdmission(before)) === (yield* withoutAdmission(after))
      )
    }).pipe(Effect.orElseSucceed(() => false))
  const authorOfLineage = (input: {
    readonly announced: JournalEntry
    readonly folderId: string
    readonly head: string
    readonly base: string
    readonly actor: OwnerPrincipalRef
  }) =>
    lineageAuthors(input).pipe(
      Effect.map(
        (authors): JournalActor =>
          Option.match(authors, {
            onNone: () => ({ kind: "runtime", for: input.actor }),
            onSome: (made) =>
              made.find((one) => one.author.kind === "person")?.author ??
              made[0]?.author ?? { kind: "runtime", for: input.actor },
          }),
      ),
    )
  const madeAgain = (input: {
    readonly spaceId: string | null
    readonly owner: LeadOwner
    readonly key: string
  }) =>
    Option.isNone(activation) ||
    input.spaceId === null ||
    input.owner.kind !== "context_identity"
      ? Effect.void
      : activation.value
          .activate({
            personId: input.owner.contextIdentityId,
            spaceId: input.spaceId,
            reason: "folder-head-automatic-change-lost",
          })
          .pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A change Outer made to a Space's folder lost at its lead and could not be made again on the version that won; the next change of its sources makes it.",
                    { key: input.key, cause: Cause.pretty(cause) },
                  ),
            ),
            Effect.forkDetach,
            Effect.asVoid,
          )
  const meet = (first: string, second: string) =>
    Effect.gen(function* () {
      const firstSeen = new Set<string>()
      const secondSeen = new Set<string>()
      let atFirst: string | null = first
      let atSecond: string | null = second
      while (
        (atFirst !== null || atSecond !== null) &&
        firstSeen.size + secondSeen.size < LINEAGE_STEPS_MAX
      ) {
        if (atFirst !== null) {
          if (secondSeen.has(atFirst)) return Option.some(atFirst)
          firstSeen.add(atFirst)
          atFirst = yield* parentOf(atFirst)
        }
        if (atSecond !== null) {
          if (firstSeen.has(atSecond)) return Option.some(atSecond)
          secondSeen.add(atSecond)
          atSecond = yield* parentOf(atSecond)
        }
      }
      return Option.none<string>()
    })
  const objectHere = (owner: string, key: string) =>
    database.db
      .select({
        version: outerLeadObjects.version,
        valueJson: outerLeadObjects.valueJson,
      })
      .from(outerLeadObjects)
      .where(
        and(eq(outerLeadObjects.owner, owner), eq(outerLeadObjects.key, key)),
      )
      .get()
  const dropQueued = (owner: string, key: string) =>
    database.db
      .delete(outerLeadWriteOutbox)
      .where(
        and(
          eq(outerLeadWriteOutbox.owner, owner),
          eq(outerLeadWriteOutbox.objectKey, key),
        ),
      )
      .run()
  const abandon = (refused: RefusedHeadWrite, why: string) =>
    dropQueued(leadOwnerId(refused.owner), refused.key).pipe(
      Effect.andThen(
        Effect.logWarning(
          "The lead refused a head this computer moved, as moved, and this computer cannot merge it again; the head stays as the lead holds it.",
          { key: refused.key, write: refused.sent.id, why },
        ),
      ),
      Effect.as(settled),
    )
  const failedTries = new Map<string, number>()
  const takeWinner = (owner: string, key: string, folderId: string) =>
    dropQueued(owner, key).pipe(
      Effect.andThen(followFolderHeadObject(database, { owner, folderId })),
    )
  const settingsCombine = (
    content: FolderContentStore,
    clashes: Array<string>,
  ) => {
    const files = combineManagedFiles(content)
    const text = (entry: {
      readonly blobAddress: string
      readonly byteLength: number
    }) =>
      content
        .readChunk({
          contentDigest: entry.blobAddress,
          offset: 0,
          maxBytes: Math.max(1, entry.byteLength),
        })
        .pipe(Effect.map((bytes) => new TextDecoder().decode(bytes)))
    const stored = (merged: string) =>
      content.importBytes(new TextEncoder().encode(merged)).pipe(
        Effect.map((kept) => ({
          blobAddress: kept.contentDigest,
          byteLength: kept.byteLength,
        })),
      )
    return (sides: Parameters<ReturnType<typeof combineManagedFiles>>[0]) =>
      Effect.gen(function* () {
        if (sides.path === SPACE_RULES_PATH) {
          if (sides.original === undefined)
            return {
              blobAddress: sides.proposal.blobAddress,
              byteLength: sides.proposal.byteLength,
            }
          const rules = yield* mergeSpaceRules({
            base: yield* decodeSpaceRules(yield* text(sides.original)),
            ours: yield* decodeSpaceRules(yield* text(sides.proposal)),
            theirs: yield* decodeSpaceRules(yield* text(sides.canonical)),
          }).pipe(
            Effect.tapError((failed) =>
              Effect.sync(() => {
                if (failed instanceof JsonMergeClash) clashes.push(failed.at)
              }),
            ),
            Effect.option,
          )
          if (Option.isNone(rules)) return undefined
          return yield* stored(spaceRulesText(rules.value))
        }
        if (sides.path.startsWith(".outer/") && sides.path.endsWith(".json")) {
          const json = yield* mergeJsonFileText({
            path: sides.path,
            base:
              sides.original === undefined ? null : yield* text(sides.original),
            ours: yield* text(sides.proposal),
            theirs: yield* text(sides.canonical),
          }).pipe(
            Effect.map(Option.some),
            Effect.catchTag("JsonMergeClash", (failed) =>
              Effect.sync(() => {
                clashes.push(`${sides.path}: ${failed.at}`)
                return Option.none<string>()
              }),
            ),
          )
          if (Option.isNone(json)) return undefined
          return yield* stored(json.value)
        }
        return yield* files(sides)
      }).pipe(Effect.catch(() => files(sides)))
  }
  const droppedAndMadeAgain = (input: {
    readonly refused: RefusedHeadWrite
    readonly folderId: string
    readonly spaceId: string | null
    readonly localHead: string
    readonly head: string
    readonly paths?: ReadonlyArray<string>
  }) =>
    Effect.gen(function* () {
      const owner = leadOwnerId(input.refused.owner)
      const taken = yield* withSqliteTransaction(
        Effect.gen(function* () {
          if (
            (yield* readFolderHead(database, input.folderId)) !==
            input.localHead
          )
            return false
          yield* takeWinner(owner, input.refused.key, input.folderId)
          return true
        }),
        database,
      )
      if (!taken)
        return waits(
          "this computer moved the Folder again while the change Outer made was set aside for the head that won",
        )
      failedTries.delete(input.refused.sent.id)
      firstRefusedAt.delete(input.refused.sent.id)
      yield* Effect.logInfo(
        `${HEAD_MOVED_FIRST} The change made here was made by Outer itself, not by a person or a Task, so it was set aside as version ${input.localHead} and is made again on the head that won.`,
        {
          code: "folder_head_automatic_change_made_again",
          folderId: input.folderId,
          kept: input.localHead,
          head: input.head,
          ...(input.paths === undefined ? {} : { paths: input.paths }),
        },
      )
      yield* madeAgain({
        spaceId: input.spaceId,
        owner: input.refused.owner,
        key: input.refused.key,
      })
      return settled
    })
  const settleFolder = (refused: RefusedHeadWrite) =>
    Effect.gen(function* () {
      const folderId = leadFolderOfHeadKey(refused.key)
      if (folderId === undefined || Option.isNone(store))
        return yield* abandon(refused, "this computer holds no Folder store")
      const owner = leadOwnerId(refused.owner)
      const current = refused.current
      if (current === undefined || current.version === null)
        return waits("the lead did not say which head it holds")
      const here = yield* objectHere(owner, refused.key)
      if (here?.version !== current.version)
        return waits(
          "this computer's copy has not taken the head that won at its lead yet",
        )
      const winnerEntry = decodeHeadEntry(current.value)
      if (Option.isNone(winnerEntry))
        return yield* abandon(refused, "the head that won names no record")
      const winner = yield* announcedBy(winnerEntry.value.entry)
      if (Option.isNone(winner))
        return waits(
          "this computer has not taken the record of the version that won yet",
        )
      const winnerVersion = winner.value.value.version
      const localHead = yield* readFolderHead(database, folderId)
      if (localHead === null) return waits("this computer holds no head")
      const keepConflict = Effect.gen(function* () {
        if ((yield* readFolderHead(database, folderId)) !== localHead)
          return yield* Effect.fail(
            new SpaceFolderError({
              code: "folder_head_conflict",
              message:
                "The saved version changed during review. Retry with the new head.",
            }),
          )
        yield* database.db
          .update(outerSpaceFolderVersions)
          .set({ conflictWith: winnerVersion.ref.versionId })
          .where(
            and(
              eq(outerSpaceFolderVersions.folderId, folderId),
              eq(outerSpaceFolderVersions.versionId, localHead),
            ),
          )
          .run()
        return yield* takeWinner(owner, refused.key, folderId)
      })
      const shared = yield* meet(winnerVersion.ref.versionId, localHead)
      if (Option.isSome(shared) && shared.value === localHead)
        return yield* withSqliteTransaction(
          takeWinner(owner, refused.key, folderId).pipe(Effect.as(settled)),
          database,
        )
      const folderRef = folderIdOf(folderId)
      const localRef = versionIdOf(localHead)
      if (Option.isNone(folderRef) || Option.isNone(localRef))
        return yield* abandon(refused, "a version id does not read")
      const actor = yield* repository.ownerForFolder(folderRef.value)
      if (Option.isNone(shared)) {
        const now = yield* Clock.currentTimeMillis
        const since = firstRefusedAt.get(refused.sent.id) ?? now
        firstRefusedAt.set(refused.sent.id, since)
        if (now - since < MERGE_DEADLINE_MILLIS)
          return waits(
            "the version that won shares no earlier version with this computer's",
          )
        const kept = yield* repository.getVersion(actor, localRef.value)
        const spaceRow = yield* database.db
          .select({ spaceId: outerSpaceFolders.spaceId })
          .from(outerSpaceFolders)
          .where(eq(outerSpaceFolders.folderId, folderId))
          .get()
        failedTries.delete(refused.sent.id)
        firstRefusedAt.delete(refused.sent.id)
        yield* toldWith(keepConflict, {
          producerTaskId: kept.producerTaskRef?.taskId,
          spaceId: spaceRow?.spaceId ?? null,
          owner: refused.owner,
          summary: `Another computer changed this Space's folder first, from a version this computer does not hold, so this change could not be merged onto it. It was kept as version ${localHead}, outside the folder; the folder keeps the other computer's version. Make this change again.`,
          key: `folder-head-kept:${refused.sent.id}`,
        })
        yield* Effect.logWarning(
          `${HEAD_MOVED_FIRST} The version that won shares no earlier version with this computer's, so the change made here was kept as version ${localHead}, outside the Folder.`,
          {
            code: "folder_head_conflict",
            folderId,
            kept: localHead,
            head: winnerVersion.ref.versionId,
          },
        )
        return settled
      }
      const base = shared.value
      const baseRef = versionIdOf(base)
      if (Option.isNone(baseRef))
        return yield* abandon(refused, "a version id does not read")
      const [original, proposal, canonical] = yield* Effect.all([
        repository.getVersion(actor, baseRef.value),
        repository.getVersion(actor, localRef.value),
        repository.getVersion(actor, winnerVersion.ref.versionId),
      ])
      const originalRoot = manifestAddressOf(original)
      const proposalRoot = manifestAddressOf(proposal)
      const canonicalRoot = manifestAddressOf(canonical)
      if (
        Option.isNone(originalRoot) ||
        Option.isNone(proposalRoot) ||
        Option.isNone(canonicalRoot)
      ) {
        const folder = yield* repository
          .get(actor, folderRef.value)
          .pipe(Effect.option)
        if (Option.isNone(folder) || folder.value.authority?.kind !== "lead")
          return yield* abandon(
            refused,
            "the Folder is not a managed file tree or Synced Lead VCS folder, so it has no merge here",
          )
        const vcsFolder = folder.value
        const now = yield* Clock.currentTimeMillis
        const since = firstRefusedAt.get(refused.sent.id) ?? now
        firstRefusedAt.set(refused.sent.id, since)
        if (
          (failedTries.get(refused.sent.id) ?? 0) >= MERGE_TRIES_MAX ||
          now - since >= MERGE_DEADLINE_MILLIS
        ) {
          failedTries.delete(refused.sent.id)
          firstRefusedAt.delete(refused.sent.id)
          yield* toldWith(keepConflict, {
            producerTaskId: proposal.producerTaskRef?.taskId,
            spaceId: vcsFolder.spaceId,
            owner: refused.owner,
            summary: `Another computer changed ${vcsFolder.displayName} first, and this change could not be merged onto it after ${MERGE_TRIES_MAX} tries or ten minutes. It was kept as version ${localHead}; the folder keeps the other computer's version.`,
            key: `folder-head-kept:${refused.sent.id}`,
          })
          return settled
        }
        for (const ver of [original, proposal, canonical]) {
          yield* runtime.ensureVersionCustody({
            spaceId: vcsFolder.spaceId,
            folderId: vcsFolder.folderId,
            versionId: ver.ref.versionId,
            preferPairId: null,
          })
        }
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const mergeTaskId =
          proposal.producerTaskRef?.taskId ?? `folder-head-again:${folderId}`
        const mergeKey = `folder-head-again:${refused.sent.id}`
        const operationId = Schema.decodeUnknownSync(
          FolderCommitOperationIdSchema,
        )(`folder_commit:${crypto.randomUUID()}`)
        const nextVersionId = Schema.decodeUnknownSync(
          SpaceFolderVersionIdSchema,
        )(`folder_version:${crypto.randomUUID()}`)
        const settlementReceiptId = Schema.decodeUnknownSync(
          SpaceFolderReceiptIdSchema,
        )(`receipt:${crypto.randomUUID()}`)
        const prepared = yield* runtime.prepareMerge(actor, {
          operationId,
          taskRef: { kind: "task", taskId: mergeTaskId },
          original: original.ref,
          proposal: proposal.ref,
          canonical: canonical.ref,
          nextVersionId,
          settlementReceiptId,
          maxPaths: 500,
          maxBytes: 1024 * 1024,
          occurredAt: at,
        })
        if (prepared.outcome !== "prepared") {
          yield* runtime
            .discardMerge(actor, mergeTaskId, mergeKey)
            .pipe(Effect.ignore)
          const conflictPaths =
            prepared.outcome === "content_conflict" ? prepared.paths : []
          const won = yield* computerThatWon(
            winnerEntry.value.entry,
            refused.owner,
          )
          return yield* withSqliteTransaction(
            Effect.gen(function* () {
              if ((yield* readFolderHead(database, folderId)) !== localHead)
                return waits(
                  "this computer moved the Folder again while merging onto the winner",
                )
              yield* keepConflict
              firstRefusedAt.delete(refused.sent.id)
              yield* noticeTo({
                producerTaskId: proposal.producerTaskRef?.taskId,
                spaceId: vcsFolder.spaceId,
                owner: refused.owner,
                summary:
                  conflictPaths.length > 0
                    ? clashSummary({
                        won,
                        paths: conflictPaths,
                        clashes: [],
                        kept: localHead,
                      })
                    : `${won} changed ${vcsFolder.displayName} first, and this change could not be automatically combined with it. Its version is kept; this change was kept as version ${localHead}.`,
                key: `folder-head-clash:${refused.sent.id}`,
              })
              return settled
            }),
            database,
          )
        }
        const mergedBase = decodeSpaceFolderVersion({
          ...canonical,
          ref: {
            ...canonical.ref,
            versionId: nextVersionId,
            ordinal: canonical.ref.ordinal + 1,
            providerRef: prepared.version.providerRef,
            providerRefDigest: prepared.version.providerRefDigest,
            providerAttestation: prepared.version.attestation,
            providerRefFormatVersion:
              prepared.version.attestation.providerRefFormatVersion,
          },
          state: "available",
          parentVersionRef: canonical.ref,
          producerTaskRef: proposal.producerTaskRef,
          settlementReceiptId,
          restoredFromVersionRef: null,
          createdAt: at,
        })
        const leadBundle = yield* runtime.exportLeadBundle({
          folder: vcsFolder,
          version: mergedBase,
          parentVersionId: canonical.ref.versionId,
        })
        const author = yield* authorOfLineage({
          announced: winner.value.entry,
          folderId,
          head: localHead,
          base,
          actor,
        })
        const vcsOutcome = yield* withSqliteTransaction(
          Effect.gen(function* () {
            if ((yield* readFolderHead(database, folderId)) !== localHead)
              return waits(
                "this computer moved the Folder again while merging onto the winner",
              )
            yield* takeWinner(owner, refused.key, folderId)
            firstRefusedAt.delete(refused.sent.id)
            yield* repository.commitSpaceFolderVersion({
              folder: vcsFolder,
              version: mergedBase,
              expectedVersionId: canonical.ref.versionId,
              operationId: mergeKey,
              taskId: proposal.producerTaskRef?.taskId ?? null,
              author,
              rules: null,
              leadBundle,
            })
            yield* Effect.logInfo(
              `${HEAD_MOVED_FIRST} The VCS change made here was merged again onto the head that won.`,
              {
                code: "folder_head_merged_again",
                folderId,
                change: localHead,
                head: winnerVersion.ref.versionId,
                merged: mergedBase.ref.versionId,
              },
            )
            return settled
          }),
          database,
        )
        if (vcsOutcome.kind === "settled") {
          yield* runtime
            .finalizeMerge(mergeTaskId, mergeKey)
            .pipe(Effect.ignore)
        } else {
          yield* runtime
            .discardMerge(actor, mergeTaskId, mergeKey)
            .pipe(Effect.ignore)
        }
        return vcsOutcome
      }
      const row = yield* database.db
        .select({
          spaceId: outerSpaceFolders.spaceId,
          role: outerSpaceFolders.role,
          displayName: outerSpaceFolders.displayName,
        })
        .from(outerSpaceFolders)
        .where(eq(outerSpaceFolders.folderId, folderId))
        .get()
      const rowSpace = Option.flatMap(Option.fromNullishOr(row), (found) =>
        spaceIdOf(found.spaceId),
      )
      const keepsFiles = yield* clients.of(refused.owner).keepsFiles
      const now = yield* Clock.currentTimeMillis
      const since = firstRefusedAt.get(refused.sent.id) ?? now
      firstRefusedAt.set(refused.sent.id, since)
      if (
        (failedTries.get(refused.sent.id) ?? 0) >= MERGE_TRIES_MAX ||
        now - since >= MERGE_DEADLINE_MILLIS
      ) {
        failedTries.delete(refused.sent.id)
        firstRefusedAt.delete(refused.sent.id)
        if (
          yield* outerAdmissionOnly({
            announced: winner.value.entry,
            folderId,
            localHead,
            base,
            originalRoot: originalRoot.value,
            proposalRoot: proposalRoot.value,
          })
        )
          return yield* droppedAndMadeAgain({
            refused,
            folderId,
            spaceId: row?.spaceId ?? null,
            localHead,
            head: winnerVersion.ref.versionId,
          })
        yield* toldWith(keepConflict, {
          producerTaskId: proposal.producerTaskRef?.taskId,
          spaceId: row?.spaceId ?? null,
          owner: refused.owner,
          summary: `Another computer changed this Space's folder first, and this change could not be merged onto it after ${MERGE_TRIES_MAX} tries or ten minutes. It was kept as version ${localHead}, outside the folder; the folder keeps the other computer's version. Make this change again.`,
          key: `folder-head-kept:${refused.sent.id}`,
        })
        yield* Effect.logWarning(
          `${HEAD_MOVED_FIRST} The change made here could not be merged again after ${MERGE_TRIES_MAX} tries, so it was kept as version ${localHead}, outside the Folder.`,
          {
            code: "folder_head_conflict",
            folderId,
            kept: localHead,
            head: winnerVersion.ref.versionId,
          },
        )
        return settled
      }
      const fetchWinnerFiles = Effect.gen(function* () {
        for (const version of [original, canonical])
          yield* runtime.spaceFolderManifest(version)
        if (row !== undefined) {
          const ours = yield* store.value.trees.diff(
            originalRoot.value,
            proposalRoot.value,
          )
          const theirs = new Set(
            (yield* store.value.trees.diff(
              originalRoot.value,
              canonicalRoot.value,
            )).map((change) => change.path),
          )
          const paths = [
            ...new Set([
              SPACE_RULES_PATH,
              ...ours
                .map((change) => change.path)
                .filter((path) => theirs.has(path)),
            ]),
          ]
          for (const root of [originalRoot.value, canonicalRoot.value])
            yield* runtime.ensureManifestPaths({
              spaceId: row.spaceId,
              folderId: folderRef.value,
              manifestAddress: root,
              preferPairId: null,
              paths,
            })
        }
      })
      const fetched = yield* Effect.result(fetchWinnerFiles)
      if (fetched._tag === "Failure") {
        if (
          !keepsFiles &&
          fetched.failure instanceof SpaceFolderError &&
          fetched.failure.code === "provider_unavailable"
        ) {
          firstRefusedAt.delete(refused.sent.id)
          const winnerName = yield* computerThatWon(
            winnerEntry.value.entry,
            refused.owner,
          )
          const folderName = row?.displayName ?? folderId
          const asleepKey = `${folderId}:${winnerVersion.ref.versionId}`
          if (!toldWinnerAsleep.has(asleepKey)) {
            toldWinnerAsleep.add(asleepKey)
            yield* tellMaker({
              producerTaskId: proposal.producerTaskRef?.taskId,
              spaceId: row?.spaceId ?? null,
              owner: refused.owner,
              summary: `Your change to ${folderName} is kept here as its newest version. A change made on ${winnerName} reached your lead first, and its files are on ${winnerName}, which is asleep; yours is put on top of it when ${winnerName} is back.`,
              key: `folder-head-winner-asleep:${asleepKey}`,
            })
          }
          return waits(
            `the version that won is on ${winnerName}, which is asleep`,
          )
        }
        return yield* Effect.fail(fetched.failure)
      }
      const clashes: Array<string> = []
      const merged = yield* store.value.trees.merge({
        original: originalRoot.value,
        proposal: proposalRoot.value,
        canonical: canonicalRoot.value,
        isProtected:
          proposal.producerTaskRef === null ? () => false : isProtectedHere,
        guarded:
          proposal.producerTaskRef === null ? () => false : holdsProtectedPaths,
        resolutions: new Map(),
        combine:
          proposal.producerTaskRef === null
            ? settingsCombine(store.value.content, clashes)
            : combineManagedFiles(store.value.content),
      })
      const conflicts = [...merged.conflicts]
      if (conflicts.length === 0) {
        const mergedChanges = yield* store.value.trees.diff(
          canonicalRoot.value,
          merged.root,
        )
        if (
          mergedChanges.some(
            (change) =>
              change.before?.kind === "symlink" ||
              change.after?.kind === "symlink",
          )
        ) {
          const linkRefusal = folderTreeSymbolicLinkRefusal(
            yield* store.value.trees.flatten(merged.root),
          )
          if (linkRefusal !== undefined) {
            conflicts.push(linkRefusal.path)
            clashes.push(folderTreeSymbolicLinkRefusalMessage(linkRefusal))
          }
        }
        const folded = yield* store.value.trees.foldingPaths(
          merged.root,
          mergedChanges,
        )
        if (folded.length > 0) {
          for (const path of folded) conflicts.push(path)
          clashes.push(folderTreeFoldingMessage(folded))
        }
      }
      const folder =
        row?.role === "space_folder" && Option.isSome(rowSpace)
          ? ((yield* repository.spaceFolder(rowSpace.value)) ?? undefined)
          : yield* repository.get(actor, folderRef.value)
      if (folder === undefined || folder.status !== "active")
        return yield* abandon(refused, "the Folder is not on this computer")
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const byOuter =
        conflicts.length > 0 &&
        (yield* outerAdmissionOnly({
          announced: winner.value.entry,
          folderId,
          localHead,
          base,
          originalRoot: originalRoot.value,
          proposalRoot: proposalRoot.value,
        }))
      if (byOuter)
        return yield* droppedAndMadeAgain({
          refused,
          folderId,
          spaceId: row?.spaceId ?? null,
          localHead,
          head: winnerVersion.ref.versionId,
          paths: conflicts,
        })
      const author = yield* authorOfLineage({
        announced: winner.value.entry,
        folderId,
        head: localHead,
        base,
        actor,
      })
      const outcome = yield* withSqliteTransaction(
        Effect.gen(function* () {
          if ((yield* readFolderHead(database, folderId)) !== localHead)
            return waits(
              "this computer moved the Folder again while its change was merged onto the head that won",
            )
          firstRefusedAt.delete(refused.sent.id)
          if (conflicts.length > 0) {
            yield* keepConflict
            yield* noticeTo({
              producerTaskId: proposal.producerTaskRef?.taskId,
              spaceId: row?.spaceId ?? null,
              owner: refused.owner,
              summary: clashSummary({
                folderName: folder.displayName,
                won: yield* computerThatWon(
                  winnerEntry.value.entry,
                  refused.owner,
                ),
                paths: conflicts,
                clashes,
                kept: localHead,
              }),
              key: `folder-head-clash:${refused.sent.id}`,
            })
            yield* Effect.logWarning(
              `${HEAD_MOVED_FIRST} The change made here was kept as version ${localHead}, outside the Folder, since it and the version that won changed the same files: ${conflicts.join(", ")}.`,
              {
                code: "folder_head_conflict",
                folderId,
                kept: localHead,
                head: winnerVersion.ref.versionId,
                paths: conflicts,
              },
            )
            return settled
          }
          yield* takeWinner(owner, refused.key, folderId)
          const again = yield* commitManagedTree({
            objects: store.value.objects,
            repository,
            folder,
            head: canonical,
            root: merged.root,
            operationId: `folder-head-again:${refused.sent.id}`,
            taskId: proposal.producerTaskRef?.taskId ?? null,
            author,
            at,
            changedRules: undefined,
          }).pipe(Effect.provide(BunCrypto.layer))
          yield* Effect.logInfo(
            `${HEAD_MOVED_FIRST} The change made here was merged again onto the head that won.`,
            {
              code: "folder_head_merged_again",
              folderId,
              change: localHead,
              head: winnerVersion.ref.versionId,
              merged: again.ref.versionId,
            },
          )
          return settled
        }),
        database,
      )
      return outcome
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.sync(() => {
              failedTries.set(
                refused.sent.id,
                (failedTries.get(refused.sent.id) ?? 0) + 1,
              )
              return waits(
                `the change could not be merged again yet: ${Cause.pretty(cause).split("\n")[0] ?? ""}`,
              )
            }),
      ),
    )
  const settleRules = (refused: RefusedHeadWrite) =>
    Effect.gen(function* () {
      const spaceId = leadSpaceOfRulesKey(refused.key)
      if (spaceId === undefined)
        return yield* abandon(refused, "the key names no Space")
      const owner = leadOwnerId(refused.owner)
      const current = refused.current
      if (current === undefined || current.version === null)
        return waits("the lead did not say which rules it holds")
      const here = yield* objectHere(owner, refused.key)
      if (here?.version !== current.version)
        return waits(
          "this computer's copy has not taken the rules that won at its lead yet",
        )
      const folders = yield* database.db
        .select({ folderId: outerSpaceFolders.folderId })
        .from(outerSpaceFolders)
        .where(eq(outerSpaceFolders.spaceId, spaceId))
        .all()
      const keys = folders.map((row) => leadFolderHeadKey(row.folderId))
      const folderPending =
        keys.length > 0 &&
        (yield* database.db
          .select({ writeId: outerLeadWriteOutbox.writeId })
          .from(outerLeadWriteOutbox)
          .where(
            and(
              eq(outerLeadWriteOutbox.owner, owner),
              inArray(outerLeadWriteOutbox.objectKey, keys),
            ),
          )
          .limit(1)
          .get()) !== undefined
      if (folderPending) return waits("the Space's Folder head settles first")
      const space = spaceIdOf(spaceId)
      if (Option.isNone(space))
        return yield* abandon(refused, "the Space id does not read")
      const folder = yield* repository.spaceFolder(space.value)
      if (folder === null) {
        yield* dropQueued(owner, leadSpaceRulesKey(spaceId))
        return settled
      }
      const head = yield* readFolderHead(database, folder.folderId)
      if (head === null) {
        yield* dropQueued(owner, leadSpaceRulesKey(spaceId))
        return settled
      }
      const spaceOwner = yield* repository.ownerForFolder(folder.folderId)
      const value = yield* spaceRulesObjectValue(database, {
        spaceId,
        owner: spaceOwner,
        versionId: head,
      })
      const named = decodeRulesValue(current.value)
      const sent = decodeRulesValue(refused.sent.body.value)
      const sameAccess =
        Option.isSome(named) &&
        canonicalJson(named.value.access) === canonicalJson(value.access)
      const winnerHolds =
        Option.isSome(sent) &&
        Option.isSome(named) &&
        Option.contains(
          yield* meet(named.value.versionId, sent.value.versionId),
          sent.value.versionId,
        )
      if (
        sameAccess &&
        ((Option.isSome(named) && named.value.versionId === head) ||
          winnerHolds)
      ) {
        yield* dropQueued(owner, leadSpaceRulesKey(spaceId))
        return settled
      }
      yield* withSqliteTransaction(
        dropQueued(owner, leadSpaceRulesKey(spaceId)).pipe(
          Effect.andThen(
            queueObjectWrite(
              { sender, signer, author: clients.computer },
              {
                owner: refused.owner,
                key: leadSpaceRulesKey(spaceId),
                base: current.version,
                value,
              },
            ),
          ),
        ),
        database,
      )
      return settled
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.succeed(
              waits(
                `the rules could not be written again yet: ${Cause.pretty(cause).split("\n")[0] ?? ""}`,
              ),
            ),
      ),
    )
  const dropFolderWrite = (dropped: DroppedHeadWrite) =>
    Effect.gen(function* () {
      const folderId = leadFolderOfHeadKey(dropped.key)
      if (folderId === undefined) return
      const owner = leadOwnerId(dropped.owner)
      const follow = followFolderHeadObject(database, { owner, folderId })
      const localHead = yield* readFolderHead(database, folderId)
      const folderRef = folderIdOf(folderId)
      const localRef =
        localHead === null ? Option.none() : versionIdOf(localHead)
      if (Option.isNone(folderRef) || Option.isNone(localRef)) {
        yield* withSqliteTransaction(follow, database)
        return
      }
      const actor = yield* repository.ownerForFolder(folderRef.value)
      const kept = yield* repository.getVersion(actor, localRef.value)
      const spaceRow = yield* database.db
        .select({ spaceId: outerSpaceFolders.spaceId })
        .from(outerSpaceFolders)
        .where(eq(outerSpaceFolders.folderId, folderId))
        .get()
      yield* toldWith(follow, {
        producerTaskId: kept.producerTaskRef?.taskId,
        spaceId: spaceRow?.spaceId ?? null,
        owner: dropped.owner,
        summary: `This change to the Space's folder could not reach the lead: ${dropped.why}. It was kept as version ${localHead}, outside the folder; the folder keeps the version the lead holds. Make this change again.`,
        key: `folder-head-dropped:${dropped.writeId}`,
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "A Folder change this computer could not send to its lead was not kept apart and told.",
              { key: dropped.key, cause: Cause.pretty(cause) },
            ),
      ),
    )
  const dropRulesWrite = (dropped: DroppedHeadWrite) =>
    Effect.gen(function* () {
      const spaceId = leadSpaceOfRulesKey(dropped.key)
      if (spaceId === undefined) return
      yield* tellMaker({
        producerTaskId: undefined,
        spaceId,
        owner: dropped.owner,
        summary: `A change to this Space's rules could not reach the lead: ${dropped.why}. The rules stay as the lead holds them. Make this change again.`,
        key: `space-rules-dropped:${dropped.writeId}`,
      })
    })
  return [
    {
      owns: (key) => leadFolderOfHeadKey(key) !== undefined,
      settle: settleFolder,
      drop: dropFolderWrite,
    },
    {
      owns: (key) => leadSpaceOfRulesKey(key) !== undefined,
      settle: settleRules,
      drop: dropRulesWrite,
    },
  ] satisfies ReadonlyArray<RefusedHeadWriteHandler>
})
