import type { LeadOwner } from "@outer/gate/contracts/lead"
import type { TaskCopyCarried } from "@outer/gate/contracts/harness-session-peer"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { FolderContentService } from "@outer/services/folder-content"
import { inArray } from "drizzle-orm"
import { Clock, Effect, FileSystem, Option, Path, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { outerSpaceFolderVersions } from "#outer/database/space-folder-schema"
import { folderNamesOf } from "#outer/fleet/carry-left-behind"
import {
  branchesToCarry,
  storeAddress,
  versionsOfBranch,
} from "#outer/fleet/task-branch-carry"
import { LeadClients } from "#outer/lead/lead-client"
import { makeFolderClosurePuts } from "#outer/lead/lead-folder-puts"
import { openLeadFolderStore } from "#outer/lead/lead-folder-store"

const decodeManagedRoot = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.Literal("managed_file_tree_manifest"),
      manifestAddress: Schema.String,
    }),
  ),
)

const rootsOf = (versionIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (versionIds.length === 0) return new Map<string, string>()
    const rows = yield* (yield* SqliteGatewayDatabase).db
      .select({
        versionId: outerSpaceFolderVersions.versionId,
        providerRef: outerSpaceFolderVersions.providerRefJson,
      })
      .from(outerSpaceFolderVersions)
      .where(inArray(outerSpaceFolderVersions.versionId, [...versionIds]))
      .all()
    return new Map(
      rows.flatMap((row) =>
        Option.match(decodeManagedRoot(row.providerRef), {
          onNone: () => [],
          onSome: (ref) => [[row.versionId, ref.manifestAddress] as const],
        }),
      ),
    )
  })

export const putCopiesToCarry = (input: {
  readonly owner: LeadOwner
  readonly taskId: string
  readonly until: number
  readonly branches: Effect.Success<ReturnType<typeof branchesToCarry>>
}) =>
  Effect.gen(function* () {
    const branches = input.branches
    const store = yield* openLeadFolderStore
    const client = (yield* LeadClients).of(input.owner)
    const keepsFiles = yield* client.keepsFiles
    const leadPut = client.put
    let putCount = 0
    const put = (request: Parameters<typeof leadPut>[0]) =>
      leadPut(request).pipe(
        Effect.tap((answer) =>
          Effect.sync(() => {
            if (answer.outcome === "held" && request.bytes.byteLength > 0)
              putCount += 1
          }),
        ),
      )
    const database = yield* SqliteGatewayDatabase
    const puts = Option.map(store, (opened) =>
      makeFolderClosurePuts(opened, database),
    )
    const carried: Array<TaskCopyCarried> = []
    const roots: Array<string> = []
    const files: Array<{
      readonly digest: string
      readonly size: number
      readonly read: (typeof branches.carried)[number]["sources"][number]["read"]
    }> = []
    const stayedIds = branches.staying.map((staying) => staying.folderId)
    let why = branches.staying[0]?.why ?? null
    for (const branch of branches.carried) {
      const offered = branch.offered
      const versions =
        offered.branch === undefined ? [] : versionsOfBranch(offered.branch)
      const known = yield* rootsOf(versions)
      const wanted = versions.flatMap((versionId) => {
        const root = known.get(versionId)
        return root === undefined ? [] : [root]
      })
      const left = input.until - (yield* Clock.currentTimeMillis)
      const missing =
        Option.isNone(puts) || wanted.length < versions.length
          ? Option.some("its versions are not held as files here")
          : !keepsFiles
            ? yield* Effect.forEach(wanted, (root) =>
                puts.value
                  .holds(root)
                  .pipe(
                    Effect.map((held) =>
                      held
                        ? Option.none<string>()
                        : Option.some(
                            "its versions are not held as files here",
                          ),
                    ),
                  ),
              ).pipe(
                Effect.map((outcomes) =>
                  Option.firstSomeOf(outcomes.filter(Option.isSome)),
                ),
              )
            : left <= 0
              ? Option.some("the release ran out of time")
              : yield* Effect.forEach(wanted, (root) =>
                  puts.value.putClosure(
                    put,
                    `carry:${input.taskId}:${offered.folderId}`,
                    root,
                  ),
                ).pipe(
                  Effect.map((outcomes) =>
                    Option.firstSomeOf(outcomes.filter(Option.isSome)),
                  ),
                  Effect.timeoutOption(left),
                  Effect.map(
                    Option.getOrElse(() =>
                      Option.some("the release ran out of time"),
                    ),
                  ),
                  Effect.catch((failed) =>
                    Effect.succeed(Option.some(String(failed))),
                  ),
                )
      if (Option.isSome(missing)) {
        stayedIds.push(offered.folderId)
        why ??= `the Task's copy did not reach the lead: ${missing.value}`
        continue
      }
      for (const source of branch.sources)
        if (source.kind === "file")
          files.push({
            digest: source.contentDigest,
            size: source.byteLength,
            read: source.read,
          })
      carried.push(offered)
      roots.push(...wanted)
    }
    const names = yield* folderNamesOf(stayedIds)
    return {
      copies: carried,
      roots: [...new Set(roots)],
      files,
      stayed: stayedIds.map((folderId) => names.get(folderId) ?? folderId),
      why,
      put: putCount,
    }
  })

export const heldInFolderStore = (digest: string) =>
  Effect.gen(function* () {
    const content = yield* Effect.serviceOption(FolderContentService)
    if (Option.isNone(content)) return false
    return yield* content.value
      .has(storeAddress(digest))
      .pipe(Effect.orElseSucceed(() => false))
  })

export const importCarriedFile = <E, R>(input: {
  readonly digest: string
  readonly folder: string
  readonly pieces: (
    write: (bytes: Uint8Array) => Effect.Effect<void, PlatformError>,
  ) => Effect.Effect<void, E, R>
}) =>
  Effect.gen(function* () {
    const content = yield* Effect.serviceOption(FolderContentService)
    if (Option.isNone(content)) return
    if (yield* heldInFolderStore(input.digest)) return
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const staged = path.join(
      input.folder,
      `${input.digest}.${crypto.randomUUID()}.entry`,
    )
    yield* fileSystem.makeDirectory(input.folder, { recursive: true })
    yield* Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const out = yield* fileSystem.open(staged, { flag: "w" })
          yield* input.pieces((bytes) => out.writeAll(bytes))
        }),
      )
      yield* content.value.importFile(staged)
    }).pipe(
      Effect.ensuring(
        fileSystem.remove(staged, { force: true }).pipe(Effect.ignore),
      ),
    )
  })
