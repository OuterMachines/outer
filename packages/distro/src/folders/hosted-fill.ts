import type { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import {
  SpaceFolderIdSchema,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Schema,
  type Scope,
  Semaphore,
} from "effect"
import { prewarmCandidatesFrom } from "#outer/folders/prewarm"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"

const HOSTED_SPACES_KEPT = 4
const FOLDERS_FILLED_PER_SPACE = 4
const FOLDERS_FILLED_KEPT = HOSTED_SPACES_KEPT * FOLDERS_FILLED_PER_SPACE
const HOSTED_SPACE_FORGOTTEN_AFTER = Duration.hours(24)
const SPACE_FOLDERS_READ_EVERY = Duration.seconds(30)
const LISTINGS_KEPT = 16
const FILLS_AT_ONCE = 1

type HostedSpace = {
  readonly folderIds: ReadonlyArray<string>
  readonly usedAt: number
  readonly readAt: number
}

export type HostedFolderFill = {
  readonly used: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly folderIds: ReadonlyArray<string>
  }) => Effect.Effect<void>
  readonly listed: (
    folderId: string,
    digests: ReadonlyArray<string>,
  ) => Effect.Effect<void>
  readonly hold: (
    holder: string,
    digests: ReadonlyArray<string>,
  ) => Effect.Effect<void>
  readonly release: (holder: string) => Effect.Effect<void>
}

const personActor = (personId: string): OwnerPrincipalRef => ({
  kind: "context_identity",
  contextIdentityId: personId,
})

const hostedHolder = (holder: string) => `hosted-place:${holder}`

const listingHolder = (folderId: string) => `hosted-folder:${folderId}`

export const makeHostedFolderFill = (deps: {
  readonly reads: Pick<
    SpaceFolderRepositoryApi,
    | "list"
    | "listAttached"
    | "assertFetchAuthorized"
    | "head"
    | "ownerForFolder"
  >
  readonly folderOnThisComputer: (
    folderId: string,
  ) => Effect.Effect<string | null, SpaceFolderError>
  readonly versionOnThisComputer: SpaceFolderRuntimeServiceApi["versionOnThisComputer"]
  readonly checkoutContents: SpaceFolderRuntimeServiceApi["checkoutContents"]
  readonly held: {
    readonly replaceFor: (
      holder: string,
      digests: Iterable<string>,
    ) => Effect.Effect<void>
    readonly releaseFor: (holder: string) => Effect.Effect<void>
  }
  readonly background: Scope.Scope
}) => {
  const spaces = new Map<string, HostedSpace>()
  const filled = new Map<string, string>()
  const running = new Set<string>()
  const again = new Set<string>()
  const listings = new Map<string, number>()
  const filling = Semaphore.makeUnsafe(FILLS_AT_ONCE)

  const forgetOld = (now: number) =>
    Effect.gen(function* () {
      const forgottenAfter = Duration.toMillis(HOSTED_SPACE_FORGOTTEN_AFTER)
      for (const [key, space] of spaces)
        if (now - space.usedAt > forgottenAfter) spaces.delete(key)
      for (const key of spaces.keys()) {
        if (spaces.size <= HOSTED_SPACES_KEPT) break
        spaces.delete(key)
      }
      for (const [folderId, at] of listings)
        if (now - at > forgottenAfter) {
          listings.delete(folderId)
          yield* deps.held.releaseFor(listingHolder(folderId))
        }
    })

  const keptFilled = (folderId: string, versionId: string) => {
    filled.delete(folderId)
    filled.set(folderId, versionId)
    for (const oldest of filled.keys()) {
      if (filled.size <= FOLDERS_FILLED_KEPT) break
      filled.delete(oldest)
    }
  }

  const fillOnce = (folderId: string) =>
    Effect.gen(function* () {
      const id =
        yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(folderId)
      const owner = yield* deps.reads.ownerForFolder(id)
      const head = yield* deps.reads.head(owner, id)
      if (filled.get(folderId) === head.ref.versionId) return
      const here =
        (yield* deps.folderOnThisComputer(folderId)) !== null ||
        (yield* deps.versionOnThisComputer({
          folderId: id,
          versionId: head.ref.versionId,
        }))
      if (!here) return
      const startedAt = yield* Clock.currentTimeMillis
      const read = yield* filling.withPermits(1)(
        deps.checkoutContents(owner, id),
      )
      keptFilled(folderId, head.ref.versionId)
      yield* Effect.logInfo(
        "This computer filled its Folder files from its own copy of a Folder that a place it hosts for another computer works in, so a checkout there is sent only the files its Task changed.",
        {
          code: "folder_place_filled",
          folderId,
          versionId: head.ref.versionId,
          files: read.contents.length,
          bytes: read.workingBytes,
          millis: (yield* Clock.currentTimeMillis) - startedAt,
        },
      )
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning(
              "This computer could not fill its Folder files from its own copy of a Folder a place it hosts works in, so a checkout there is sent every file it lacks.",
              {
                code: "folder_place_fill_failed",
                folderId,
                cause: Cause.pretty(cause),
              },
            ),
      ),
    )

  const fill = (folderId: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (running.has(folderId)) {
        again.add(folderId)
        return Effect.void
      }
      running.add(folderId)
      return fillOnce(folderId).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            running.delete(folderId)
            return again.delete(folderId) ? fill(folderId) : Effect.void
          }),
        ),
        Effect.forkIn(deps.background),
        Effect.asVoid,
      )
    })

  const readable = (personId: string, folderIds: Iterable<string>) =>
    Effect.filter([...new Set(folderIds)], (folderId) =>
      Schema.decodeUnknownEffect(SpaceFolderIdSchema)(folderId).pipe(
        Effect.flatMap((id) =>
          deps.reads.assertFetchAuthorized(personActor(personId), id),
        ),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
    )

  const spaceFolders = (personId: string, spaceId: string) =>
    Effect.gen(function* () {
      const space = yield* Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(
        spaceId,
      )
      const actor = personActor(personId)
      return prewarmCandidatesFrom(
        spaceId,
        yield* deps.reads.list(actor, { spaceId: space }),
        yield* deps.reads.listAttached(actor, space),
      ).map((folder) => folder.folderId)
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "The Folders of a Space a place here works for could not be read, so only the Folders its checkout names are filled.",
              {
                code: "folder_place_fill_unlisted",
                spaceId,
                cause: Cause.pretty(cause),
              },
            ).pipe(Effect.as<ReadonlyArray<string>>([])),
      ),
    )

  const used: HostedFolderFill["used"] = (input) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const key = `${input.personId}\u0000${input.spaceId}`
      const known = spaces.get(key)
      const fresh =
        known === undefined ||
        now - known.readAt >= Duration.toMillis(SPACE_FOLDERS_READ_EVERY)
      const chosen = (yield* readable(input.personId, [
        ...input.folderIds,
        ...(fresh
          ? yield* spaceFolders(input.personId, input.spaceId)
          : (known?.folderIds ?? [])),
      ])).slice(0, FOLDERS_FILLED_PER_SPACE)
      spaces.delete(key)
      spaces.set(key, {
        folderIds: chosen,
        usedAt: now,
        readAt: fresh ? now : (known?.readAt ?? now),
      })
      yield* forgetOld(now)
      for (const folderId of chosen) yield* fill(folderId)
    }).pipe(Effect.forkIn(deps.background), Effect.asVoid)

  const listed: HostedFolderFill["listed"] = (folderId, digests) =>
    Effect.gen(function* () {
      listings.delete(folderId)
      listings.set(folderId, yield* Clock.currentTimeMillis)
      for (const oldest of listings.keys()) {
        if (listings.size <= LISTINGS_KEPT) break
        listings.delete(oldest)
        yield* deps.held.releaseFor(listingHolder(oldest))
      }
      yield* deps.held.replaceFor(listingHolder(folderId), digests)
    })

  const hostedFill: HostedFolderFill = {
    used,
    listed,
    hold: (holder, digests) =>
      deps.held.replaceFor(hostedHolder(holder), digests),
    release: (holder) => deps.held.releaseFor(hostedHolder(holder)),
  }
  return hostedFill
}
