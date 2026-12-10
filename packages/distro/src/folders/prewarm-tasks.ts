import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { placeKey } from "@outer/gate/contracts/place"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  PREWARM_PLUGIN_ID,
  type SpaceDeclaration,
  type TaskDeclaration,
} from "@outer/gate/contracts/space-declaration"
import {
  type SpaceFolder,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  computerLabel,
  type OfferedPlace,
  placeCannot,
} from "@outer/gate/contracts/space-places"
import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { SandboxExecutionSurfaceExecution } from "@outer/services/sandbox"
import { canonicalJson } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import { and, eq } from "drizzle-orm"
import { Cause, Effect, Option, PubSub, Ref, Schema, Stream } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { openOwnPlaceChanges } from "#outer/execution-host/space-own-places"
import { PlaceRegistry } from "#outer/execution-host/registry"
import {
  TaskPlaceAuthority,
  type TaskPlaceAuthorityApi,
} from "#outer/execution-host/task-place"
import {
  folderBaseClassOf,
  folderBaseDeclared,
  PREWARM_RUN_LIMIT_MS,
} from "#outer/folders/folder-bases"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import { readFolderSharing } from "#outer/folders/folder-stream"
import {
  headPrewarmScript,
  ownerPrewarmOf,
  PREWARM_SCRIPT,
  prewarmFolderTrusted,
} from "#outer/folders/prewarm"
import {
  SpaceFolderRepository,
  type SpaceFolderRepositoryApi,
} from "#outer/folders/repository"
import {
  SpaceFolderRuntimeService,
  type SpaceFolderRuntimeServiceApi,
} from "#outer/folders/service"
import { freeTaskFolderName } from "#outer/folders/copy-on-edit/task-folder"
import { openDeclaredRoots } from "#outer/spaces/default-root"
import { spaceArchived } from "#outer/spaces/space-archive"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { SpaceConverge } from "#outer/spaces/space-converge-service"

const PREWARM_KEY_HEX = 16
const PREWARM_TRIGGER_KEY = "folder"
const PREWARM_TOOLS = ["task_files", "run"] as const
const PREWARM_CHANGES_SETTLE = "2 seconds"
const PREWARM_FAILURE_TAIL = 1500

type PrewarmSources = {
  readonly database: SqliteGatewayDatabaseService
  readonly reads: Pick<
    SpaceFolderRepositoryApi,
    "list" | "listAttached" | "assertFetchAuthorized" | "head" | "getVersion"
  >
  readonly files: Pick<
    SpaceFolderRuntimeServiceApi,
    "versionHoldsFile" | "versionOnThisComputer" | "bringVersionHere"
  >
  readonly places: Pick<
    TaskPlaceAuthorityApi,
    "space" | "declarations" | "computers"
  >
  readonly crypto: Crypto.Crypto
}

const runsAShell = (place: OfferedPlace) =>
  placeCannot(place, ["binaries", "commands", "program"]) === undefined

const ownersPlace = (
  place: OfferedPlace,
  owner: ContextIdentityOwnerPrincipalRef,
) =>
  place.owner === null ||
  place.owner.contextIdentityId === owner.contextIdentityId

const sandboxNotOffered = new Set<string>()

const sandboxOf = (place: OfferedPlace, offered: ReadonlyArray<OfferedPlace>) =>
  offered.find(
    (candidate) =>
      candidate.host.computerId === place.host.computerId &&
      candidate.sharesInstance === true &&
      candidate.pluginId === place.pluginId &&
      candidate.confinement === "kernel_confined" &&
      !candidate.unbound &&
      runsAShell(candidate),
  )

const baseClassOf = (place: OfferedPlace) =>
  folderBaseClassOf({
    placeId: place.placeId,
    computerId: place.host.computerId,
    onDisk: place.sharesInstance === true,
  })

function prewarmBasePlaces(input: {
  readonly attached: ReadonlyArray<{
    readonly placeId: string
    readonly computer: { readonly computerId: string }
    readonly ownedBy: ContextIdentityOwnerPrincipalRef | null
  }>
  readonly offered: ReadonlyMap<string, OfferedPlace>
  readonly owner: ContextIdentityOwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const offered = [...input.offered.values()]
    const bases = new Map<string, OfferedPlace>()
    for (const attachment of input.attached) {
      if (
        attachment.ownedBy !== null &&
        attachment.ownedBy.contextIdentityId !== input.owner.contextIdentityId
      )
        continue
      const place = input.offered.get(
        placeKey(attachment.placeId, attachment.computer.computerId),
      )
      if (
        place === undefined ||
        !runsAShell(place) ||
        !ownersPlace(place, input.owner)
      )
        continue
      if (place.sharesInstance !== true) {
        bases.set(baseClassOf(place), place)
        continue
      }
      const sandbox = sandboxOf(place, offered)
      if (sandbox === undefined) {
        if (!sandboxNotOffered.has(place.host.computerId)) {
          sandboxNotOffered.add(place.host.computerId)
          yield* Effect.logInfo(
            "This computer offers no sandboxed place for Folder prewarm Tasks, so no prewarmed build is kept for Tasks on it.",
            {
              code: "folder_prewarm_no_sandbox",
              computerId: place.host.computerId,
            },
          )
        }
        continue
      }
      const baseClass = baseClassOf(sandbox)
      const held = bases.get(baseClass)
      if (
        held === undefined ||
        placeKey(sandbox.placeId, sandbox.host.computerId) <
          placeKey(held.placeId, held.host.computerId)
      )
        bases.set(baseClass, sandbox)
    }
    return [...bases.entries()].map(([baseClass, base]) => ({
      baseClass,
      base,
    }))
  })
}

function prewarmFolderName(folder: Pick<SpaceFolder, "mentionHandle">) {
  return freeTaskFolderName(folder.mentionHandle, new Set())
}

function shellQuoted(text: string) {
  return `'${text.replaceAll("'", `'\\''`)}'`
}

function prewarmCommand(folderName: string) {
  const script = `bash ${PREWARM_SCRIPT}`
  return `cd "\${OUTER_TASK_FOLDER:-.}"/${shellQuoted(folderName)} && if [ -z "$(nice -n 10 true 2>&1)" ]; then nice -n 10 ${script}; else ${script}; fi`
}

function prewarmProgramSource(folderName: string) {
  return [
    `const FOLDER = ${JSON.stringify(folderName)}`,
    "async function callable(name) {",
    '  const address = "outer://system/task/callables/" + name',
    "  let cursor",
    "  do {",
    "    const page = await tools.search({",
    "      limit: 100,",
    "      ...(cursor ? { cursor } : {}),",
    "    })",
    "    const entry = page.items.find((item) => item.callableAddress === address)",
    "    if (entry)",
    "      return entry.path",
    '        .split(".")',
    "        .slice(1)",
    "        .reduce((value, key) => value[key], tools)",
    "    cursor = page.nextCursor",
    "  } while (cursor)",
    '  throw new Error("The prewarm program requires the callable " + name)',
    "}",
    "function clashesIn(value, depth) {",
    '  if (value === null || typeof value !== "object" || depth > 8) return []',
    "  if (Array.isArray(value))",
    "    return value.flatMap((item) => clashesIn(item, depth + 1))",
    '  if (value.folder === FOLDER + "/" && Array.isArray(value.clashes))',
    '    return value.clashes.map((clash) => FOLDER + "/" + clash.path)',
    "  return Object.values(value).flatMap((item) => clashesIn(item, depth + 1))",
    "}",
    "async function restored() {",
    "  const answer = await files({",
    '    action: "restore",',
    '    to: "base",',
    "    paths: [FOLDER],",
    "  })",
    '  if (!answer.ok && !answer.error.message.includes("unchanged:"))',
    "    throw new Error(answer.error.message)",
    "}",
    "let files",
    "async function prewarm() {",
    '  files = await callable("task_files")',
    '  const checkedOut = await files({ action: "checkout", folders: [FOLDER] })',
    "  if (!checkedOut.ok) throw new Error(checkedOut.error.message)",
    "  await restored()",
    '  let pulled = await files({ action: "pull", folders: [FOLDER] })',
    "  if (!pulled.ok) throw new Error(pulled.error.message)",
    "  const clashes = [...new Set(clashesIn(pulled.data, 0))]",
    "  if (clashes.length > 0) {",
    "    pulled = await files({",
    '      action: "pull",',
    "      folders: [FOLDER],",
    '      resolve: clashes.map((path) => ({ path, take: "folder" })),',
    "    })",
    "    if (!pulled.ok) throw new Error(pulled.error.message)",
    "  }",
    `  const ran = await run(${JSON.stringify(prewarmCommand(folderName))})`,
    "  if (ran.exitCode !== 0) {",
    "    await restored().catch(() => undefined)",
    "    const said = (ran.stderr.trim().length > 0 ? ran.stderr : ran.stdout).trim()",
    "    throw new Error(",
    `      "${PREWARM_SCRIPT} in " + FOLDER + " exited with code " + ran.exitCode + (said.length > 0 ? ": " + said.slice(-${PREWARM_FAILURE_TAIL}) : "."),`,
    "    )",
    "  }",
    "  await restored()",
    `  return "${PREWARM_SCRIPT} built " + FOLDER + "."`,
    "}",
    "try {",
    "  return await prewarm()",
    "} catch (error) {",
    "  console.log(error instanceof Error ? error.message : String(error))",
    "  throw error",
    "}",
  ].join("\n")
}

function prewarmGoal(title: string) {
  return {
    statement: `${title}: keep the ignored outputs ${PREWARM_SCRIPT} builds ready there at the Folder's newest version, so Tasks in that place start from them.`,
    details: null,
  }
}

function prewarmDeclaration(input: {
  readonly key: string
  readonly title: string
  readonly folderId: string
  readonly folderName: string
  readonly placeId: string
  readonly computerId: string
}): SpaceDeclaration {
  return {
    key: input.key,
    title: input.title,
    goal: prewarmGoal(input.title),
    executor: {
      kind: "program",
      language: "code_mode",
      source: prewarmProgramSource(input.folderName),
    },
    standing: true,
    place: { placeId: input.placeId, computer: input.computerId },
    tools: [...PREWARM_TOOLS],
    triggers: [
      {
        key: PREWARM_TRIGGER_KEY,
        source: { kind: "folder_changed", folderId: input.folderId },
      },
    ],
  }
}

export function prewarmFolderIdOfDeclaration(
  declaration: Pick<SpaceDeclaration, "triggers">,
): string | undefined {
  for (const trigger of declaration.triggers ?? [])
    if (trigger.source.kind === "folder_changed") return trigger.source.folderId
  return undefined
}

export function prewarmFolderIdOfTask(
  task: Pick<TaskRecord, "declaration" | "triggers">,
): string | undefined {
  if (task.declaration?.plugin !== PREWARM_PLUGIN_ID) return undefined
  for (const trigger of task.triggers ?? [])
    if (trigger.source.kind === "folder_changed") return trigger.source.folderId
  return undefined
}

export function prewarmDeclarationOfRoot(
  root: Pick<TaskRecord, "title" | "executor" | "tools" | "triggers"> & {
    readonly declaration: Pick<TaskDeclaration, "key" | "place">
  },
): Option.Option<SpaceDeclaration> {
  const executor = root.executor
  const place = root.declaration.place
  const triggers = (root.triggers ?? []).flatMap((trigger) =>
    trigger.source.kind === "folder_changed"
      ? [{ key: trigger.key, source: trigger.source }]
      : [],
  )
  const [trigger] = triggers
  if (
    executor?.kind !== "program" ||
    !("source" in executor) ||
    place === undefined ||
    root.title === undefined ||
    trigger === undefined
  )
    return Option.none()
  return Option.some({
    key: root.declaration.key,
    title: root.title,
    goal: prewarmGoal(root.title),
    executor,
    standing: true,
    place,
    tools: [...(root.tools ?? PREWARM_TOOLS)],
    triggers: [trigger],
  })
}

type PrewarmCandidate = {
  readonly folder: SpaceFolder
  readonly base: OfferedPlace
  readonly baseClass: string
}

type PrewarmMemo = Map<string, ReadonlyArray<PrewarmCandidate>>

function prewarmCandidates(input: {
  readonly spaceId: string
  readonly sources: PrewarmSources
}) {
  return Effect.gen(function* () {
    const database = input.sources.database
    if (
      yield* spaceArchived(input.spaceId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      )
    )
      return []
    const space = yield* readRulesSpace(database, input.spaceId)
    if (isAccountSpace(space)) return []
    const owner = space.owner
    if (owner.kind !== "context_identity") return []
    const spaceId = yield* Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(
      input.spaceId,
    )
    const prewarm = yield* ownerPrewarmOf({
      database,
      reads: input.sources.reads,
      files: input.sources.files,
      owner,
      spaceId,
    })
    if (Option.isNone(prewarm) || prewarm.value.folderIds.length === 0)
      return []
    const chosen = new Set<string>(prewarm.value.folderIds)
    const listed = new Map<string, SpaceFolder>()
    for (const folder of [
      ...(yield* input.sources.reads.list(owner, { spaceId })),
      ...(yield* input.sources.reads.listAttached(owner, spaceId)),
    ])
      if (folder.status === "active" && chosen.has(folder.folderId))
        listed.set(folder.folderId, folder)
    let openPrewarmFolders: ReadonlySet<string> | undefined
    const hasOpenPrewarmRoot = (folderId: string) =>
      Effect.gen(function* () {
        if (openPrewarmFolders === undefined) {
          const roots = yield* openDeclaredRoots(input.spaceId).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.orElseSucceed(() => []),
          )
          openPrewarmFolders = new Set(
            roots.flatMap((root) =>
              root.declaration.plugin !== PREWARM_PLUGIN_ID
                ? []
                : (root.triggers ?? []).flatMap((trigger) =>
                    trigger.source.kind === "folder_changed"
                      ? [trigger.source.folderId]
                      : [],
                  ),
            ),
          )
        }
        return openPrewarmFolders.has(folderId)
      })
    const folders = yield* Effect.filter([...listed.values()], (folder) =>
      prewarmFolderTrusted({
        database,
        folderId: folder.folderId,
        folderSpaceId: folder.spaceId,
        ownerId: owner.contextIdentityId,
      }).pipe(
        Effect.flatMap((trusted) =>
          trusted
            ? headPrewarmScript({
                reads: input.sources.reads,
                files: input.sources.files,
                owner,
                spaceId: folder.spaceId,
                folderId: folder.folderId,
              }).pipe(
                Effect.flatMap((status) =>
                  status.kind === "known"
                    ? Effect.succeed(status.holds)
                    : status.prior !== null
                      ? Effect.succeed(status.prior)
                      : hasOpenPrewarmRoot(folder.folderId),
                ),
              )
            : Effect.succeed(false),
        ),
      ),
    )
    if (folders.length === 0) return []
    const rules = yield* input.sources.places.space(input.spaceId)
    const bases = yield* prewarmBasePlaces({
      attached: rules.places?.attached ?? [],
      offered: yield* input.sources.places.declarations,
      owner: {
        kind: "context_identity",
        contextIdentityId: owner.contextIdentityId,
      },
    })
    return folders.flatMap((folder) =>
      bases.map(
        ({ base, baseClass }): PrewarmCandidate => ({
          folder,
          base,
          baseClass,
        }),
      ),
    )
  })
}

function rivalCandidates(input: {
  readonly spaceId: string
  readonly sources: PrewarmSources
  readonly memo: PrewarmMemo
}) {
  const known = input.memo.get(input.spaceId)
  if (known !== undefined) return Effect.succeed(known)
  return prewarmCandidates(input).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logInfo(
            "Whether another Space prewarms a shared Folder could not be read, so it is taken not to.",
            {
              code: "folder_prewarm_rival_unread",
              spaceId: input.spaceId,
              cause: Cause.pretty(cause),
            },
          ).pipe(Effect.as<ReadonlyArray<PrewarmCandidate>>([])),
    ),
    Effect.tap((found) =>
      Effect.sync(() => input.memo.set(input.spaceId, found)),
    ),
  )
}

function prewarmsHere(input: {
  readonly spaceId: string
  readonly candidate: PrewarmCandidate
  readonly sources: PrewarmSources
  readonly memo: PrewarmMemo
}) {
  return Effect.gen(function* () {
    const folder = input.candidate.folder
    if (folder.spaceId === input.spaceId) return true
    const qualifies = (spaceId: string) =>
      rivalCandidates({
        spaceId,
        sources: input.sources,
        memo: input.memo,
      }).pipe(
        Effect.map((found) =>
          found.some(
            (rival) =>
              rival.folder.folderId === folder.folderId &&
              rival.baseClass === input.candidate.baseClass,
          ),
        ),
      )
    if (yield* qualifies(folder.spaceId)) return false
    const sharing = yield* readFolderSharing({
      database: input.sources.database,
      spaceId: folder.spaceId,
      folderId: folder.folderId,
    })
    const rivals = [...sharing.attachments]
      .filter(
        ([spaceId, attachment]) =>
          attachment.attachedBy !== null && spaceId < input.spaceId,
      )
      .map(([spaceId]) => spaceId)
      .toSorted()
    for (const rival of rivals) if (yield* qualifies(rival)) return false
    return true
  })
}

function prewarmWinners(input: {
  readonly spaceId: string
  readonly sources: PrewarmSources
  readonly memo: PrewarmMemo
}) {
  return Effect.gen(function* () {
    const mine = yield* prewarmCandidates(input)
    input.memo.set(input.spaceId, mine)
    return yield* Effect.filter(mine, (candidate) =>
      prewarmsHere({ ...input, candidate }),
    )
  })
}

function declarationsOf(input: {
  readonly winners: ReadonlyArray<PrewarmCandidate>
  readonly sources: PrewarmSources
}) {
  return Effect.gen(function* () {
    if (input.winners.length === 0) return []
    const computers = yield* input.sources.places.computers
    return yield* Effect.forEach(input.winners, ({ folder, base }) =>
      Effect.gen(function* () {
        const computerId = base.host.computerId
        const hash = yield* sha256Hex([
          canonicalJson([folder.folderId, base.placeId, computerId]),
        ]).pipe(Effect.provideService(Crypto.Crypto, input.sources.crypto))
        return prewarmDeclaration({
          key: `prewarm.${hash.slice(0, PREWARM_KEY_HEX)}`,
          title: `Prewarm ${folder.displayName} in ${base.placeId}@${computerLabel(computerId, computers)}`,
          folderId: folder.folderId,
          folderName: prewarmFolderName(folder),
          placeId: base.placeId,
          computerId,
        })
      }),
    )
  })
}

export function prewarmDeclarations(input: {
  readonly spaceId: string
  readonly sources: PrewarmSources
}) {
  return prewarmWinners({ ...input, memo: new Map() }).pipe(
    Effect.flatMap((winners) =>
      declarationsOf({ winners, sources: input.sources }),
    ),
  )
}

const prewarmLookHubs = new WeakMap<object, PubSub.PubSub<string>>()

function openPrewarmLooks(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const held = prewarmLookHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<string>()
    const raced = prewarmLookHubs.get(database.db)
    if (raced !== undefined) return raced
    prewarmLookHubs.set(database.db, hub)
    return hub
  })
}

export function prewarmLookAgain(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return openPrewarmLooks(database).pipe(
    Effect.flatMap((hub) => PubSub.publish(hub, spaceId)),
    Effect.asVoid,
  )
}

const heldSpaceIds = (database: SqliteGatewayDatabaseService) =>
  database.db
    .select({ spaceId: outerSpaceFolders.spaceId })
    .from(outerSpaceFolders)
    .where(
      and(
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolders.status, "active"),
      ),
    )
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.spaceId)))

export function startPrewarmConverge() {
  return Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const converge = yield* Effect.serviceOption(SpaceConverge)
    const reads = yield* Effect.serviceOption(SpaceFolderRepository)
    const files = yield* Effect.serviceOption(SpaceFolderRuntimeService)
    const places = yield* Effect.serviceOption(TaskPlaceAuthority)
    const crypto = yield* Effect.serviceOption(Crypto.Crypto)
    if (
      Option.isNone(database) ||
      Option.isNone(converge) ||
      Option.isNone(reads) ||
      Option.isNone(files) ||
      Option.isNone(places) ||
      Option.isNone(crypto)
    )
      return
    const sources: PrewarmSources = {
      database: database.value,
      reads: reads.value,
      files: files.value,
      places: places.value,
      crypto: crypto.value,
    }
    const seen = new Map<
      string,
      { readonly json: string; readonly declared: ReadonlyArray<string> }
    >()
    const waiting = yield* Ref.make<ReadonlySet<string> | "every">(new Set())
    const look = (spaceId: string, memo: PrewarmMemo) =>
      prewarmWinners({ spaceId, sources, memo }).pipe(
        Effect.flatMap((winners) =>
          declarationsOf({ winners, sources }).pipe(
            Effect.flatMap((declared) => {
              const now = canonicalJson(declared)
              const before = seen.get(spaceId)
              seen.set(spaceId, {
                json: now,
                declared: winners.map((winner) =>
                  folderBaseDeclared({
                    folderId: winner.folder.folderId,
                    baseClass: winner.baseClass,
                  }),
                ),
              })
              return (before === undefined && declared.length === 0) ||
                before?.json === now
                ? Effect.void
                : converge.value.convergeInBackground(spaceId)
            }),
          ),
        ),
        Effect.as(true),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logInfo(
                "Whether a Space's Folder prewarm Tasks changed could not be read; the next change to its Folders or places looks again.",
                {
                  code: "folder_prewarm_look_failed",
                  spaceId,
                  cause: Cause.pretty(cause),
                },
              ).pipe(Effect.as(false)),
        ),
      )
    const pass = (wanted: ReadonlySet<string> | "every") =>
      Effect.gen(function* () {
        const held = yield* heldSpaceIds(database.value).pipe(Effect.option)
        const memo: PrewarmMemo = new Map()
        const spaceIds =
          wanted !== "every"
            ? [...wanted]
            : Option.isSome(held)
              ? held.value
              : []
        const looked = yield* Effect.forEach(spaceIds, (spaceId) =>
          look(spaceId, memo),
        )
        if (Option.isSome(held)) {
          const holding = new Set(held.value)
          for (const spaceId of seen.keys())
            if (!holding.has(spaceId)) seen.delete(spaceId)
        }
        yield* files.value.settleFolderBases({
          declared:
            Option.isSome(held) &&
            !looked.includes(false) &&
            held.value.every((spaceId) => seen.has(spaceId))
              ? new Set([...seen.values()].flatMap((known) => known.declared))
              : null,
        })
      })
    const sharersOf = (change: {
      readonly spaceId: string
      readonly folderId: string
    }) =>
      readFolderSharing({
        database: database.value,
        spaceId: change.spaceId,
        folderId: change.folderId,
      }).pipe(
        Effect.map(
          (sharing): ReadonlySet<string> | "every" =>
            new Set([
              change.spaceId,
              ...[...sharing.attachments]
                .filter(([, attachment]) => attachment.attachedBy !== null)
                .map(([spaceId]) => spaceId),
            ]),
        ),
        Effect.orElseSucceed((): ReadonlySet<string> | "every" => "every"),
      )
    const registry = yield* Effect.serviceOption(PlaceRegistry)
    yield* Stream.mergeAll(
      [
        Stream.succeed<ReadonlySet<string> | "every">("every"),
        Stream.fromPubSub(yield* openFolderHeadHub(database.value)).pipe(
          Stream.mapEffect(sharersOf),
        ),
        Stream.fromPubSub(yield* openOwnPlaceChanges(database.value)).pipe(
          Stream.map((): ReadonlySet<string> | "every" => "every"),
        ),
        Stream.fromPubSub(yield* openPrewarmLooks(database.value)).pipe(
          Stream.map((): ReadonlySet<string> | "every" => "every"),
        ),
        files.value.custodyArrivals.pipe(
          Stream.map((): ReadonlySet<string> | "every" => "every"),
        ),
        Option.isSome(registry)
          ? registry.value.offersChanged.pipe(
              Stream.map((): ReadonlySet<string> | "every" => "every"),
            )
          : Stream.empty,
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.tap((spaces) =>
        Ref.update(waiting, (held) =>
          held === "every" || spaces === "every"
            ? "every"
            : new Set([...held, ...spaces]),
        ),
      ),
      Stream.debounce(PREWARM_CHANGES_SETTLE),
      Stream.runForEach(() =>
        Ref.getAndSet(waiting, new Set()).pipe(Effect.flatMap(pass)),
      ),
      Effect.forkScoped,
    )
  })
}

export function prewarmRunLimit(
  task: Pick<TaskRecord, "declaration">,
  surface: SandboxExecutionSurfaceExecution | undefined,
): SandboxExecutionSurfaceExecution | undefined {
  if (surface === undefined || task.declaration?.plugin !== PREWARM_PLUGIN_ID)
    return surface
  return {
    ...surface,
    runnerConfig: { ...surface.runnerConfig, timeoutMs: PREWARM_RUN_LIMIT_MS },
  }
}
