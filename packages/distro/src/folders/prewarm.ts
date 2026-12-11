import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { ExecutionConfinementClass } from "@outer/gate/contracts/execution-host"
import type {
  ContextIdentityOwnerPrincipalRef,
  OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { placeKey } from "@outer/gate/contracts/place"
import type {
  SpaceFolder,
  SpaceFolderId,
  SpaceFolderPrewarmPlace,
  SpaceFolderPrewarmPlaces,
  SpaceFolderSpaceId,
  SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import {
  computerLabel,
  type OfferedPlace,
  placeCannot,
} from "@outer/gate/contracts/space-places"
import { desc, eq } from "drizzle-orm"
import { Cause, Effect, Option } from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { outerRootFolderScopeRevisions } from "#outer/database/space-folder-schema"
import type { TaskPlaceAuthorityApi } from "#outer/execution-host/task-place"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import type {
  PlaceSparePrewarmed,
  PlaceSparePrewarmRead,
} from "@outer/services/place"
import { parseScopeRevision } from "#outer/folders/repository/shared"
import { readSpaceRulesView } from "#outer/spaces/space-rules-read"
import { spaceOwnerOf, spaceStanders } from "#outer/spaces/space-standing"
import { readFolderSharing } from "#outer/folders/folder-stream"

type PrewarmCandidate = Pick<
  SpaceFolder,
  "folderId" | "spaceId" | "role" | "status" | "family"
>

type PrewarmReads = Pick<
  SpaceFolderRepositoryApi,
  "list" | "listAttached" | "assertFetchAuthorized" | "head" | "getVersion"
>

const ownFolderOf = (spaceId: string, folder: PrewarmCandidate) =>
  folder.spaceId === spaceId &&
  (folder.role === "space_folder" || folder.role === "owner_folder")

export const prewarmCandidatesFrom = <Candidate extends PrewarmCandidate>(
  spaceId: string,
  own: ReadonlyArray<Candidate>,
  attached: ReadonlyArray<Candidate>,
): ReadonlyArray<Candidate> => {
  const bound = new Map<string, Candidate>()
  for (const folder of own)
    if (ownFolderOf(spaceId, folder)) bound.set(folder.folderId, folder)
  for (const folder of attached) bound.set(folder.folderId, folder)
  return [...bound.values()].filter(
    (folder) =>
      folder.status === "active" &&
      folder.family === "materializable_file_tree",
  )
}

export type FolderPrewarmChoices = {
  readonly folders: ReadonlyMap<string, boolean>
  readonly places: ReadonlyMap<string, boolean>
}

export const prewarmPlaceKey = (
  folderId: string,
  placeId: string,
  computerId: string,
) => `${folderId}\u0000${placeKey(placeId, computerId)}`

export const prewarmEligiblePlaces = (input: {
  readonly attached: ReadonlyArray<{
    readonly placeId: string
    readonly computer: { readonly computerId: string }
    readonly ownedBy: ContextIdentityOwnerPrincipalRef | null
  }>
  readonly offered: ReadonlyMap<string, OfferedPlace>
  readonly owner: ContextIdentityOwnerPrincipalRef
}): ReadonlyArray<OfferedPlace> => {
  const seen = new Set<string>()
  const eligible: Array<OfferedPlace> = []
  for (const attachment of input.attached) {
    if (
      attachment.ownedBy !== null &&
      attachment.ownedBy.contextIdentityId !== input.owner.contextIdentityId
    )
      continue
    const key = placeKey(attachment.placeId, attachment.computer.computerId)
    if (seen.has(key)) continue
    const place = input.offered.get(key)
    if (
      place === undefined ||
      placeCannot(place, ["binaries", "commands", "program"]) !== undefined ||
      (place.owner !== null &&
        place.owner.contextIdentityId !== input.owner.contextIdentityId)
    )
      continue
    seen.add(key)
    eligible.push(place)
  }
  return eligible
}

export const prewarmEnabledForPlace = (input: {
  readonly folderId: string
  readonly folderDefaultOn: boolean
  readonly place: {
    readonly placeId: string
    readonly computerId: string
    readonly confinement: ExecutionConfinementClass
  }
  readonly choices: FolderPrewarmChoices
}) => {
  const placeChoice = input.choices.places.get(
    prewarmPlaceKey(
      input.folderId,
      input.place.placeId,
      input.place.computerId,
    ),
  )
  if (placeChoice !== undefined) return { on: placeChoice, explicitPlace: true }
  if (input.place.confinement === "unconfined")
    return { on: false, explicitPlace: false }
  const folderChoice = input.choices.folders.get(input.folderId)
  return {
    on: folderChoice ?? input.folderDefaultOn,
    explicitPlace: false,
  }
}

export const prewarmChoicesOf = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
}) =>
  readSpaceRulesView({
    database: input.database,
    spaceId: input.spaceId,
    versionId: null,
    mainVersionId: undefined,
  }).pipe(
    Effect.map(
      (view): FolderPrewarmChoices => ({
        folders: new Map<string, boolean>(
          (view.rules.folderPrewarm ?? []).map((setting) => [
            setting.folderId,
            setting.prewarm,
          ]),
        ),
        places: new Map<string, boolean>(
          (view.rules.folderPrewarmPlaces ?? []).map((setting) => [
            prewarmPlaceKey(
              setting.folderId,
              setting.placeId,
              setting.computer,
            ),
            setting.prewarm,
          ]),
        ),
      }),
    ),
    Effect.catchIf(
      (cause) => cause.code === "rules_missing",
      () =>
        Effect.succeed<FolderPrewarmChoices>({
          folders: new Map<string, boolean>(),
          places: new Map<string, boolean>(),
        }),
    ),
  )

export const PREWARM_SCRIPT = ".outer/prewarm.sh"

const soleOwnedBy = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly ownerId: string
}) =>
  Effect.gen(function* () {
    const owner = yield* spaceOwnerOf(input.database, input.spaceId)
    if (owner?.kind !== "context_identity" || owner.id !== input.ownerId)
      return false
    return (yield* spaceStanders(input.database, input.spaceId)).every(
      (stander) => stander.contextIdentityId === input.ownerId,
    )
  })

export const prewarmFolderTrusted = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly folderId: string
  readonly folderSpaceId: string
  readonly ownerId: string
}) =>
  Effect.gen(function* () {
    if (
      !(yield* soleOwnedBy({
        database: input.database,
        spaceId: input.folderSpaceId,
        ownerId: input.ownerId,
      }))
    )
      return false
    const sharing = yield* readFolderSharing({
      database: input.database,
      spaceId: input.folderSpaceId,
      folderId: input.folderId,
    })
    for (const [spaceId, attachment] of sharing.attachments)
      if (
        attachment.attachedBy !== null &&
        !(yield* soleOwnedBy({
          database: input.database,
          spaceId,
          ownerId: input.ownerId,
        }))
      )
        return false
    return true
  }).pipe(Effect.orElseSucceed(() => false))

type PrewarmFiles = Pick<
  SpaceFolderRuntimeServiceApi,
  "versionHoldsFile" | "versionOnThisComputer" | "bringVersionHere"
>

const PREWARM_SCRIPT_ANSWERS_KEPT = 256
const MAX_PRIOR_PREWARM_VERSIONS = 8

const prewarmScriptAnswers = new Map<string, boolean>()

const rememberPrewarmScript = (key: string, holds: boolean) => {
  prewarmScriptAnswers.delete(key)
  prewarmScriptAnswers.set(key, holds)
  for (const oldest of prewarmScriptAnswers.keys()) {
    if (prewarmScriptAnswers.size <= PREWARM_SCRIPT_ANSWERS_KEPT) break
    prewarmScriptAnswers.delete(oldest)
  }
}

const prewarmScriptKey = (version: SpaceFolderVersion) =>
  `${version.ref.folderId}\u0000${version.ref.versionId}`

const localVersionHoldsPrewarmScript = (input: {
  readonly files: PrewarmFiles
  readonly owner: OwnerPrincipalRef
  readonly version: SpaceFolderVersion
}) =>
  Effect.gen(function* () {
    const key = prewarmScriptKey(input.version)
    const known = prewarmScriptAnswers.get(key)
    if (known !== undefined) return Option.some(known)
    const here = yield* input.files.versionOnThisComputer({
      folderId: input.version.ref.folderId,
      versionId: input.version.ref.versionId,
    })
    if (!here) return Option.none<boolean>()
    const holds = yield* input.files.versionHoldsFile(input.owner, {
      version: input.version,
      path: PREWARM_SCRIPT,
    })
    rememberPrewarmScript(key, holds)
    return Option.some(holds)
  })

export type HeadPrewarmScript =
  | { readonly kind: "known"; readonly holds: boolean }
  | { readonly kind: "arriving"; readonly prior: boolean | null }

export const headPrewarmScript = (input: {
  readonly reads: Pick<PrewarmReads, "head" | "getVersion">
  readonly files: PrewarmFiles
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string
  readonly folderId: SpaceFolderId
}): Effect.Effect<HeadPrewarmScript> =>
  Effect.gen(function* () {
    const head = yield* input.reads.head(input.owner, input.folderId)
    const checked = yield* localVersionHoldsPrewarmScript({
      files: input.files,
      owner: input.owner,
      version: head,
    })
    if (Option.isSome(checked))
      return { kind: "known" as const, holds: checked.value }
    yield* input.files.bringVersionHere({
      spaceId: input.spaceId,
      folderId: head.ref.folderId,
      versionId: head.ref.versionId,
    })
    let cursor = head.parentVersionRef
    for (
      let hops = 0;
      cursor !== null && hops < MAX_PRIOR_PREWARM_VERSIONS;
      hops += 1
    ) {
      const prior = yield* input.reads.getVersion(input.owner, cursor.versionId)
      const held = yield* localVersionHoldsPrewarmScript({
        files: input.files,
        owner: input.owner,
        version: prior,
      })
      if (Option.isSome(held))
        return { kind: "arriving" as const, prior: held.value }
      cursor = prior.parentVersionRef
    }
    return { kind: "arriving" as const, prior: null }
  }).pipe(
    Effect.orElseSucceed(() => ({ kind: "known" as const, holds: false })),
  )

export const headHoldsPrewarmScript = (input: {
  readonly reads: Pick<PrewarmReads, "head" | "getVersion">
  readonly files: PrewarmFiles
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string
  readonly folderId: SpaceFolderId
}) =>
  headPrewarmScript(input).pipe(
    Effect.map((status) =>
      status.kind === "known" ? status.holds : (status.prior ?? false),
    ),
  )

const folderDefaultPrewarmOn = (input: {
  readonly reads: Pick<PrewarmReads, "head" | "getVersion">
  readonly files: PrewarmFiles
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string
  readonly folder: PrewarmCandidate
}) =>
  !ownFolderOf(input.spaceId, input.folder)
    ? Effect.succeed(true)
    : headHoldsPrewarmScript({
        reads: input.reads,
        files: input.files,
        owner: input.owner,
        spaceId: input.folder.spaceId,
        folderId: input.folder.folderId,
      })

const prewarmedIn = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly reads: Pick<PrewarmReads, "head" | "getVersion">
  readonly files: PrewarmFiles
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string
  readonly folders: ReadonlyArray<PrewarmCandidate>
  readonly place?:
    | {
        readonly placeId: string
        readonly computerId: string
        readonly confinement: ExecutionConfinementClass
      }
    | undefined
}) =>
  Effect.gen(function* () {
    const choices = yield* prewarmChoicesOf(input)
    const chosen = yield* Effect.filter(input.folders, (folder) =>
      Effect.gen(function* () {
        if (input.place !== undefined) {
          const placeChoice = choices.places.get(
            prewarmPlaceKey(
              folder.folderId,
              input.place.placeId,
              input.place.computerId,
            ),
          )
          if (placeChoice !== undefined) return placeChoice
          if (input.place.confinement === "unconfined") return false
        }
        const choice = choices.folders.get(folder.folderId)
        if (choice !== undefined) return choice
        return yield* folderDefaultPrewarmOn({
          reads: input.reads,
          files: input.files,
          owner: input.owner,
          spaceId: input.spaceId,
          folder,
        })
      }),
    )
    return chosen.map((folder) => folder.folderId).sort()
  })

const hostedBy = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly owner: OwnerPrincipalRef
}) =>
  input.database.db
    .select({ personId: outerServerSettings.hostOwnerPersonId })
    .from(outerServerSettings)
    .get()
    .pipe(
      Effect.map(
        (host) =>
          input.owner.kind === "context_identity" &&
          host?.personId === input.owner.contextIdentityId,
      ),
    )

export const ownerPrewarmGrantedFolders = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly reads: PrewarmReads
  readonly owner: OwnerPrincipalRef
  readonly spaceId: SpaceFolderSpaceId
}) =>
  Effect.gen(function* () {
    if (!(yield* hostedBy(input))) return []
    const candidates = prewarmCandidatesFrom(
      input.spaceId,
      yield* input.reads.list(input.owner, { spaceId: input.spaceId }),
      yield* input.reads.listAttached(input.owner, input.spaceId),
    )
    return yield* Effect.filter(candidates, (folder) =>
      input.reads.assertFetchAuthorized(input.owner, folder.folderId).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.code !== "provider_unavailable",
          () => Effect.succeed(false),
        ),
      ),
    )
  })

type OwnerPrewarm = {
  readonly folderIds: ReadonlyArray<SpaceFolderId>
  readonly ownFolders: ReadonlyArray<SpaceFolderId>
}

export const ownerPrewarmOf = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly reads: PrewarmReads
  readonly files: PrewarmFiles
  readonly owner: OwnerPrincipalRef
  readonly spaceId: SpaceFolderSpaceId
  readonly place?:
    | {
        readonly placeId: string
        readonly computerId: string
        readonly confinement: ExecutionConfinementClass
      }
    | undefined
}): Effect.Effect<Option.Option<OwnerPrewarm>> =>
  Effect.gen(function* () {
    const granted = yield* ownerPrewarmGrantedFolders(input)
    if (granted.length === 0)
      return Option.some({ folderIds: [], ownFolders: [] })
    const chosen = new Set<string>(
      yield* prewarmedIn({
        database: input.database,
        reads: input.reads,
        files: input.files,
        owner: input.owner,
        spaceId: input.spaceId,
        folders: granted,
        place: input.place,
      }),
    )
    const prewarmed = granted.filter((folder) => chosen.has(folder.folderId))
    return Option.some({
      folderIds: prewarmed.map((folder) => folder.folderId).sort(),
      ownFolders: prewarmed
        .filter((folder) => ownFolderOf(input.spaceId, folder))
        .map((folder) => folder.folderId),
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logInfo(
            "The Folders a Space prewarms could not be read, so its spare VM is left as it is until the next look.",
            { spaceId: input.spaceId, cause: String(cause) },
          ).pipe(Effect.as(Option.none<OwnerPrewarm>())),
    ),
  )

export type PrewarmListed = {
  readonly prewarmed: ReadonlyArray<SpaceFolderId>
  readonly prewarmPlaces?: ReadonlyArray<SpaceFolderPrewarmPlaces> | undefined
}

export const prewarmListedFor = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly reads: PrewarmReads
  readonly files: PrewarmFiles
  readonly places?:
    | Pick<TaskPlaceAuthorityApi, "space" | "declarations" | "computers">
    | undefined
  readonly actor: OwnerPrincipalRef
  readonly spaceId: SpaceFolderSpaceId
}): Effect.Effect<Option.Option<PrewarmListed>> =>
  Effect.gen(function* () {
    const owner = yield* spaceOwnerOf(input.database, input.spaceId)
    if (
      owner?.kind !== "context_identity" ||
      input.actor.kind !== "context_identity" ||
      owner.id !== input.actor.contextIdentityId ||
      !(yield* hostedBy({ database: input.database, owner: input.actor }))
    )
      return Option.none<PrewarmListed>()
    const granted = yield* ownerPrewarmGrantedFolders({
      database: input.database,
      reads: input.reads,
      owner: input.actor,
      spaceId: input.spaceId,
    })
    const choices = yield* prewarmChoicesOf({
      database: input.database,
      spaceId: input.spaceId,
    })
    const defaults = new Map<string, boolean>()
    for (const folder of granted)
      defaults.set(
        folder.folderId,
        yield* folderDefaultPrewarmOn({
          reads: input.reads,
          files: input.files,
          owner: input.actor,
          spaceId: input.spaceId,
          folder,
        }),
      )
    const prewarmed = granted
      .filter((folder) => {
        const folderChoice = choices.folders.get(folder.folderId)
        return folderChoice ?? defaults.get(folder.folderId) ?? false
      })
      .map((folder) => folder.folderId)
      .sort()
    if (input.places === undefined)
      return Option.some<PrewarmListed>({ prewarmed })
    const rules = yield* input.places.space(input.spaceId)
    const offered = yield* input.places.declarations
    const computers = yield* input.places.computers
    const eligible = prewarmEligiblePlaces({
      attached: rules.places?.attached ?? [],
      offered,
      owner: input.actor,
    })
    const prewarmPlaces: Array<SpaceFolderPrewarmPlaces> = granted.map(
      (folder) => ({
        folderId: folder.folderId,
        places: eligible.map(
          (place): SpaceFolderPrewarmPlace => ({
            placeId: place.placeId,
            computerId: place.host.computerId,
            computerName: computerLabel(place.host.computerId, computers),
            displayName: place.displayName,
            confinement: place.confinement,
            prewarm: prewarmEnabledForPlace({
              folderId: folder.folderId,
              folderDefaultOn: defaults.get(folder.folderId) ?? false,
              place: {
                placeId: place.placeId,
                computerId: place.host.computerId,
                confinement: place.confinement,
              },
              choices,
            }).on,
          }),
        ),
      }),
    )
    return Option.some<PrewarmListed>({ prewarmed, prewarmPlaces })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A Space's prewarm settings could not be read, so its Folders are listed without them.",
            { spaceId: input.spaceId, cause: String(cause) },
          ).pipe(Effect.as(Option.none<PrewarmListed>())),
    ),
  )

type PrewarmFolder = {
  readonly folderId: SpaceFolderId
  readonly contents: Effect.Effect<PlaceSparePrewarmRead | null>
}

export type PrewarmLeftOut =
  | { readonly reason: "elsewhere" }
  | { readonly reason: "unreadable"; readonly cause: string }

export const prewarmFoldersOf = (input: {
  readonly reads: PrewarmReads
  readonly owner: OwnerPrincipalRef
  readonly folderIds: ReadonlyArray<SpaceFolderId>
  readonly folderOnThisComputer: (
    folderId: string,
  ) => Effect.Effect<string | null, Error>
  readonly versionOnThisComputer: SpaceFolderRuntimeServiceApi["versionOnThisComputer"]
  readonly checkoutContents: SpaceFolderRuntimeServiceApi["checkoutContents"]
  readonly read: (folderId: SpaceFolderId) => Effect.Effect<void>
  readonly leftOut: (
    folderId: SpaceFolderId,
    leftOut: PrewarmLeftOut,
  ) => Effect.Effect<void>
}): ReadonlyArray<PrewarmFolder> =>
  input.folderIds.map((folderId) => ({
    folderId,
    contents: Effect.gen(function* () {
      const here =
        (yield* input.folderOnThisComputer(folderId)) !== null ||
        (yield* input.versionOnThisComputer({
          folderId,
          versionId: (yield* input.reads.head(input.owner, folderId)).ref
            .versionId,
        }))
      if (!here) {
        yield* input.leftOut(folderId, { reason: "elsewhere" })
        return null
      }
      const read = yield* input.checkoutContents(input.owner, folderId)
      yield* input.read(folderId)
      return read
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "A prewarmed Folder's checkout could not be read, so it is left out of the Space's VMs until it can.",
          {
            code: "vm_spare_prewarm_unreadable",
            folderId,
            cause: String(cause),
          },
        ).pipe(
          Effect.andThen(
            input.leftOut(folderId, {
              reason: "unreadable",
              cause: String(cause),
            }),
          ),
          Effect.as(null),
        ),
      ),
    ),
  }))

type PrewarmMissing = { readonly folderId: string } & (
  | PrewarmLeftOut
  | { readonly reason: "no_room" }
)

export const prewarmMissingFrom = (input: {
  readonly leftOut: ReadonlyMap<string, PrewarmLeftOut>
  readonly kept: PlaceSparePrewarmed
}): ReadonlyArray<PrewarmMissing> =>
  [
    ...[...input.leftOut].map(
      ([folderId, leftOut]): PrewarmMissing => ({ folderId, ...leftOut }),
    ),
    ...input.kept.skipped.map(
      (folderId): PrewarmMissing => ({ folderId, reason: "no_room" }),
    ),
  ].sort((left, right) => left.folderId.localeCompare(right.folderId))

export const logSparePrewarm = (input: {
  readonly spaceId: string
  readonly folders: number
  readonly missing: ReadonlyArray<PrewarmMissing>
  readonly kept: PlaceSparePrewarmed
}) => {
  const sent = {
    contents: input.kept.contents,
    sent: input.kept.sent,
    bytes: input.kept.bytes,
    roomBytes: input.kept.roomBytes,
  }
  if (input.missing.length === 0)
    return Effect.logInfo(
      "A spare VM holds every Folder its Space prewarms, so the Task that claims it is sent only what changed in them since.",
      {
        code: "vm_spare_prewarm_sent",
        spaceId: input.spaceId,
        folders: input.folders,
        ...sent,
      },
    )
  return Effect.logInfo(
    input.missing.length === input.folders
      ? "A spare VM holds none of the Folders its Space prewarms, so the Task that claims it is sent their files at its checkout."
      : "A spare VM holds only some of the Folders its Space prewarms, so the Task that claims it is sent the others' files at its checkout.",
    {
      code: "vm_spare_prewarm_left_out",
      spaceId: input.spaceId,
      folders: input.folders,
      given: input.folders - input.missing.length,
      leftOut: JSON.stringify(input.missing),
      ...sent,
    },
  )
}

export const unattachedPrewarmFolders = (input: {
  readonly reads: Pick<PrewarmReads, "list" | "listAttached">
  readonly actor: OwnerPrincipalRef
  readonly spaceId: SpaceFolderSpaceId
  readonly folderIds: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    if (input.folderIds.length === 0) return []
    const candidates = new Set<string>(
      prewarmCandidatesFrom(
        input.spaceId,
        yield* input.reads.list(input.actor, { spaceId: input.spaceId }),
        yield* input.reads.listAttached(input.actor, input.spaceId),
      ).map((folder) => folder.folderId),
    )
    return input.folderIds.filter((folderId) => !candidates.has(folderId))
  })

export const scopeHoldsPrewarm = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
  readonly spaceId: string
  readonly prewarmed: ReadonlySet<string>
  readonly ownFolders: ReadonlySet<string>
}) =>
  input.prewarmed.size === 0
    ? Effect.succeed(true)
    : input.database.db
        .select()
        .from(outerRootFolderScopeRevisions)
        .where(eq(outerRootFolderScopeRevisions.rootId, input.rootId))
        .orderBy(desc(outerRootFolderScopeRevisions.sequence))
        .limit(1)
        .get()
        .pipe(
          Effect.map((row) => {
            if (row === undefined) return false
            const scope = parseScopeRevision(row).scope
            if (scope.kind === "space_wide") return true
            const granted = new Set<string>(scope.folderIds)
            return [...input.prewarmed].every(
              (folderId) =>
                granted.has(folderId) || input.ownFolders.has(folderId),
            )
          }),
          Effect.orElseSucceed(() => false),
        )
