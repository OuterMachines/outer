import { LeadContent } from "#outer/lead/lead-content"
import {
  followFolderHeadObject,
  headObjectHere,
  readFolderHead,
} from "#outer/folders/folder-head-objects"
import {
  SqliteTransactionRetryOutside,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { parentRootOfVersion } from "#outer/lead/lead-folder-puts"
import {
  LEAD_WRITE_SCHEMA,
  leadFolderHeadKey,
  LeadFolderHeadValueSchema,
  leadOwnerId,
  type LeadFolderHeadKind,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import {
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import {
  LeadRecordSender,
  queueObjectWrite,
} from "#outer/lead/lead-record-sender"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { resourceRulesMarker } from "#outer/spaces/resource-rules-marker"

export type FolderHeadInput = {
  readonly folderId: string
  readonly spaceId: string
  readonly ownerPrincipal: OwnerPrincipalRef
}

type FolderHeadRecord = {
  readonly entry: string
  readonly kind: LeadFolderHeadKind
}

type FolderHeadContent = {
  readonly rulesVersion?: string | undefined
  readonly base: string | null
  readonly parentVersionId: string | null
  readonly content?: ReadonlyArray<string>
  readonly opaqueContent?: ReadonlyArray<string> | undefined
}

const HEAD_FOLLOW_BOUND = Duration.seconds(5)
const HEAD_FOLLOW_SPACING = Duration.millis(100)

const decodeHead = Schema.decodeUnknownOption(LeadFolderHeadValueSchema)

export class FolderHeadMoved extends Data.TaggedError("FolderHeadMoved")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class FolderHeadStalled extends Data.TaggedError("FolderHeadStalled")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class FolderHeadUnreachable extends Data.TaggedError(
  "FolderHeadUnreachable",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type FolderHead = FolderHeadRecord & {
  readonly version: string
}

type FolderHeadsApi = {
  readonly read: (
    input: FolderHeadInput,
  ) => Effect.Effect<Option.Option<FolderHead>, FolderHeadUnreachable>
  readonly base: (
    input: FolderHeadInput,
  ) => Effect.Effect<string | null, FolderHeadUnreachable>
  readonly baseFor: (
    input: FolderHeadInput,
    expectedVersionId: string | null,
  ) => Effect.Effect<
    string | null,
    FolderHeadMoved | FolderHeadStalled | FolderHeadUnreachable
  >
  readonly advance: (
    input: FolderHeadInput & FolderHeadRecord & FolderHeadContent,
  ) => Effect.Effect<string, FolderHeadMoved | FolderHeadUnreachable>
  readonly advanceAfterCommit: (
    input: FolderHeadInput & FolderHeadRecord & FolderHeadContent,
  ) => Effect.Effect<void, SpaceFolderError>
}

export class FolderHeads extends Context.Service<FolderHeads, FolderHeadsApi>()(
  "@outer/distro/FolderHeads",
) {}

const ownerOf = (principal: OwnerPrincipalRef): LeadOwner =>
  principal.kind === "context_identity"
    ? {
        kind: "context_identity",
        contextIdentityId: principal.contextIdentityId,
      }
    : { kind: "collective", collectiveContextId: principal.collectiveContextId }

export const folderHeadsLayer = Layer.effect(
  FolderHeads,
  Effect.gen(function* () {
    const clients = yield* LeadClients
    const signer = yield* LeadSigner
    const sender = yield* LeadRecordSender
    const database = yield* SqliteGatewayDatabase
    const leadContent = yield* Effect.serviceOption(LeadContent)
    const allContentOf = (input: FolderHeadContent): ReadonlyArray<string> => {
      const merged = [...(input.content ?? []), ...(input.opaqueContent ?? [])]
      return merged.length <= 1 ? merged : [...new Set(merged)]
    }
    const holdHere = (
      input: FolderHeadInput & FolderHeadRecord & FolderHeadContent,
    ) =>
      Effect.gen(function* () {
        const owner = ownerOf(input.ownerPrincipal)
        if (!(yield* clients.of(owner).keepsFiles)) return true
        if (Option.isNone(leadContent)) return true
        const ownerId = leadOwnerId(owner)
        const root = input.content?.[0]
        if (root !== undefined) {
          const parent = yield* parentRootOfVersion(
            database,
            input.parentVersionId,
          )
          yield* leadContent.value.holdVersion(ownerId, {
            root,
            parent,
          })
        }
        const opaque = input.opaqueContent
        if (opaque !== undefined && opaque.length > 0) {
          const heldCount = yield* leadContent.value.holdAddresses(
            ownerId,
            opaque,
          )
          if (heldCount < new Set(opaque).size) return false
        }
        return true
      }).pipe(
        Effect.catch((failed) =>
          Effect.logWarning(
            "A Folder version made here could not be held for its owner at this lead; its head goes through the write queue, which puts its files at the lead before the head moves.",
            { folderId: input.folderId, cause: failed.message },
          ).pipe(Effect.as(false)),
        ),
      )
    const unreachable = (cause: unknown) =>
      new FolderHeadUnreachable({
        message: "This computer could not reach the folder's head at its lead.",
        cause,
      })
    const object = (input: FolderHeadInput) =>
      Effect.gen(function* () {
        const answer = yield* clients
          .of(ownerOf(input.ownerPrincipal))
          .read({ keys: [leadFolderHeadKey(input.folderId)] })
          .pipe(Effect.mapError(unreachable))
        if (answer.outcome !== "read")
          return yield* Effect.fail(unreachable(answer.message))
        const found = answer.objects[0]
        if (found === undefined)
          return yield* Effect.fail(unreachable("The lead read no object."))
        return found
      })
    const read = (input: FolderHeadInput) =>
      object(input).pipe(
        Effect.map((found) => {
          const value = decodeHead(found.value)
          return Option.isSome(value) && found.version !== null
            ? Option.some({ ...value.value, version: found.version })
            : Option.none<FolderHead>()
        }),
      )
    const base = (input: FolderHeadInput) =>
      database.db
        .select({ version: outerLeadObjects.version })
        .from(outerLeadObjects)
        .where(
          and(
            eq(
              outerLeadObjects.owner,
              leadOwnerId(ownerOf(input.ownerPrincipal)),
            ),
            eq(outerLeadObjects.key, leadFolderHeadKey(input.folderId)),
          ),
        )
        .get()
        .pipe(
          Effect.map((row) => row?.version ?? null),
          Effect.mapError(unreachable),
        )
    const followedHere = (input: FolderHeadInput) =>
      Effect.gen(function* () {
        const owner = leadOwnerId(ownerOf(input.ownerPrincipal))
        yield* withSqliteTransaction(
          followFolderHeadObject(database, {
            owner,
            folderId: input.folderId,
            forwardOnly: true,
          }),
          database,
        )
        const object = yield* headObjectHere(database, {
          owner,
          folderId: input.folderId,
        })
        if (Option.isNone(object) || object.value.queuedHere) return true
        const { state } = object.value
        if (state.kind === "version")
          return (
            state.versionId ===
            (yield* readFolderHead(database, input.folderId))
          )
        if (state.kind === "no_baseline")
          return (yield* readFolderHead(database, input.folderId)) === null
        if (state.kind === "entry_missing") return false
        return true
      })
    const untilFollowed = (input: FolderHeadInput) =>
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis
        const followed = yield* followedHere(input).pipe(
          Effect.repeat({
            until: (level) => level,
            schedule: Schedule.spaced(HEAD_FOLLOW_SPACING),
          }),
          Effect.timeoutOption(HEAD_FOLLOW_BOUND),
        )
        const millis = (yield* Clock.currentTimeMillis) - started
        if (Option.isSome(followed))
          return yield* Effect.logInfo(
            "This computer's Folder head followed the newer version its lead holds; the change that lost to it is prepared again on it.",
            { code: "folder_head_followed", folderId: input.folderId, millis },
          )
        yield* Effect.logWarning(
          "This computer's Folder head did not follow the newer version its lead holds in time, so the change made on the older head is refused.",
          {
            code: "folder_head_not_followed",
            folderId: input.folderId,
            millis,
          },
        )
        return yield* new FolderHeadStalled({
          message:
            "This computer's Folder head did not follow the newer version its lead holds in time.",
        })
      })
    const baseFor = (
      input: FolderHeadInput,
      expectedVersionId: string | null,
    ) =>
      Effect.gen(function* () {
        const object = yield* headObjectHere(database, {
          owner: leadOwnerId(ownerOf(input.ownerPrincipal)),
          folderId: input.folderId,
        }).pipe(Effect.mapError(unreachable))
        if (Option.isNone(object)) return null
        const { version, state, queuedHere } = object.value
        if (expectedVersionId === null || queuedHere) return version
        if (state.kind === "version" && state.versionId === expectedVersionId)
          return version
        if (state.kind === "non_version_entry") {
          yield* Effect.logInfo(
            "Healing a Folder head object at the lead that pointed at a non-version entry.",
            {
              code: "folder_head_healed",
              folderId: input.folderId,
              entryKind: state.entryKind,
            },
          )
          return version
        }
        if (state.kind === "invalid")
          return yield* new FolderHeadStalled({
            message: "This Folder's head object at its lead is unreadable.",
          })
        const here = yield* readFolderHead(database, input.folderId).pipe(
          Effect.option,
        )
        const behind =
          state.kind === "entry_missing" ||
          (Option.isSome(here) &&
            (state.kind === "version"
              ? state.versionId !== here.value
              : here.value !== null))
        return yield* new FolderHeadMoved({
          message:
            "The folder's head object at the lead names a newer version than the one this change was prepared on.",
          ...(behind
            ? {
                cause: new SqliteTransactionRetryOutside({
                  message:
                    "This computer's Folder head has not yet followed the newer version its lead holds, so the change waits for it and is prepared again on it.",
                  first: untilFollowed(input),
                }),
              }
            : {}),
        })
      })
    const headValue = (input: FolderHeadRecord & FolderHeadContent) =>
      Effect.gen(function* () {
        const marker = input.rulesVersion
          ? yield* resourceRulesMarker(database, input.rulesVersion).pipe(
              Effect.mapError(unreachable),
            )
          : {}
        return { entry: input.entry, kind: input.kind, ...marker }
      })
    const advance = (
      input: FolderHeadInput & FolderHeadRecord & FolderHeadContent,
    ) =>
      Effect.gen(function* () {
        const owner = ownerOf(input.ownerPrincipal)
        const write = yield* signer
          .write({
            schema: LEAD_WRITE_SCHEMA,
            author: yield* clients.computer.pipe(Effect.mapError(unreachable)),
            owner,
            key: leadFolderHeadKey(input.folderId),
            expected: input.base,
            value: yield* headValue(input),
            content: [...allContentOf(input)],
            writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
          .pipe(Effect.mapError(unreachable))
        const answer = yield* clients
          .of(owner)
          .write({ write })
          .pipe(Effect.mapError(unreachable))
        if (answer.outcome === "written") return answer.version
        return yield* Effect.fail(
          answer.reason === "version_moved"
            ? new FolderHeadMoved({
                message:
                  "The folder's head moved at its lead after the version this change was based on.",
              })
            : unreachable(answer.message),
        )
      })
    const advanceAfterCommit = (
      input: FolderHeadInput & FolderHeadRecord & FolderHeadContent,
    ) =>
      Effect.gen(function* () {
        const owner = ownerOf(input.ownerPrincipal)
        const allContent = allContentOf(input)
        const queued = headValue(input).pipe(
          Effect.flatMap((value) =>
            queueObjectWrite(
              { sender, signer, author: clients.computer },
              {
                owner,
                key: leadFolderHeadKey(input.folderId),
                base: input.base,
                value,
                content: allContent,
              },
            ),
          ),
          Effect.catch((failed) =>
            Effect.logWarning(
              "A Folder's head could not be queued for its lead, so it stays behind the Folder's newest record until the next change.",
              { folderId: input.folderId, cause: failed.message },
            ),
          ),
        )
        if (!(yield* clients.of(owner).inProcess)) return yield* queued
        if (!(yield* holdHere(input))) return yield* queued
        return yield* advance(input).pipe(
          Effect.asVoid,
          Effect.catchTags({
            FolderHeadMoved: (moved) =>
              Effect.fail(
                new SpaceFolderError({
                  code: "folder_head_conflict",
                  message:
                    "The canonical head moved before this merge held its seat; reprepare against the new head.",
                  cause: moved,
                }),
              ),
            FolderHeadUnreachable: (lost) =>
              Effect.logWarning(
                "A Folder's head object could not be written at the lead with its change; the write is queued and sent again until the lead takes it.",
                { folderId: input.folderId, cause: lost.message },
              ).pipe(Effect.andThen(queued)),
          }),
        )
      })
    return FolderHeads.of({
      read,
      base,
      baseFor,
      advance,
      advanceAfterCommit,
    })
  }),
)
