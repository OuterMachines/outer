import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { FLEET_PLUGIN_BUILD_LISTING_PATH } from "@outer/gate/contracts/fleet-fact-sync"
import { cloneTree } from "@outer/services/clone-tree"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"
import { eq } from "drizzle-orm"
import { Clock, Context, Data, Effect, Layer, Result, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { outerPluginBuilds } from "#outer/database/plugin-store-schema"
import {
  type ProductDistributionPlugin,
  ProductDistributionService,
} from "#outer/distribution/product-distribution"
import {
  bumpPluginStoreRevision,
  pluginInstallRows,
  type PluginInstallRow,
} from "#outer/plugins/plugin-install-list"
import { readPluginArtifact } from "#outer/plugins/artifact-reader"
import { verifiedCopyStamps } from "#outer/plugins/verified-copy-stamps"
import {
  isBuiltInPluginArtifact,
  validatePluginArtifact,
} from "#outer/plugins/artifact-validator"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import * as Crypto from "@outer/utils/crypto"

export const NO_BUILD = `sha256:${"0".repeat(64)}`

const JUST_PLACED_MS = 10 * 60 * 1000

export type PluginBuildRow = typeof outerPluginBuilds.$inferSelect

export function buildHex(checksum: string) {
  return checksum.startsWith("sha256:") ? checksum.slice(7) : checksum
}

function listedChecksum(plugin: Pick<ProductDistributionPlugin, "integrity">) {
  return `sha256:${plugin.integrity.artifactFingerprint}`
}

export function pluginBuildTarget(input: {
  readonly listed: ProductDistributionPlugin | undefined
  readonly install: PluginInstallRow | undefined
  readonly row: PluginBuildRow | undefined
  readonly appMoved: boolean
}): string | null {
  const { listed, install, row } = input
  const wanted = install?.wantedChecksum ?? null
  if (listed === undefined) return wanted ?? row?.checksum ?? null
  const newest = listedChecksum(listed)
  if (input.appMoved) return newest
  if (listed.marketplace === undefined)
    return wanted !== null && wanted === row?.checksum ? wanted : newest
  if (wanted === null) return row?.checksum ?? newest
  if (wanted === newest || wanted === row?.checksum) return wanted
  const askedSinceItMoved =
    install !== undefined &&
    row !== undefined &&
    install.decidedAt > row.movedAt
  return wanted === row?.previousChecksum && askedSinceItMoved
    ? wanted
    : (row?.checksum ?? newest)
}

export function buildIsTrusted(input: {
  readonly listed: ProductDistributionPlugin | undefined
  readonly checksum: string
  readonly row: PluginBuildRow | undefined
}) {
  const { listed, checksum, row } = input
  if (
    listed !== undefined &&
    listed.marketplace?.personal !== true &&
    listedChecksum(listed) === checksum
  )
    return true
  if (row?.checksum === checksum) return row.trusted
  if (row?.previousChecksum === checksum) return row.previousTrusted
  return false
}

export class PluginBuildUnavailable extends Data.TaggedError(
  "PluginBuildUnavailable",
)<{
  readonly message: string
}> {}

type PluginBuildPeersApi = {
  readonly fetch: (input: {
    readonly checksum: string
    readonly target: string
  }) => Effect.Effect<boolean>
}

const buildPeers = new WeakMap<object, PluginBuildPeersApi>()

export function offerPluginBuildPeers(
  database: SqliteGatewayDatabaseService,
  peers: PluginBuildPeersApi,
) {
  return Effect.sync(() => {
    buildPeers.set(database.db, peers)
  })
}

export type PluginStoreApi = {
  readonly root: string
  readonly rootOf: (checksum: string) => string
  readonly rows: Effect.Effect<ReadonlyMap<string, PluginBuildRow>>
  readonly installs: Effect.Effect<ReadonlyMap<string, PluginInstallRow>>
  readonly listed: (pluginId: string) => ProductDistributionPlugin | undefined
  readonly buildOf: (pluginId: string) => Effect.Effect<string | null>
  readonly place: (input: {
    readonly pluginId: string
    readonly checksum: string
  }) => Effect.Effect<void, PluginBuildUnavailable>
  readonly placeFolder: (input: {
    readonly pluginId: string
    readonly checksum: string
    readonly folder: string
  }) => Effect.Effect<void, PluginBuildUnavailable>
  readonly move: (input: {
    readonly pluginId: string
    readonly checksum: string
  }) => Effect.Effect<boolean>
  readonly collect: (input: {
    readonly retain: ReadonlySet<string>
  }) => Effect.Effect<number>
  readonly readBuildFile: (input: {
    readonly checksum: string
    readonly path: string
    readonly offset: number
    readonly maxBytes: number
  }) => Effect.Effect<{
    readonly bytes: Uint8Array
    readonly totalBytes: number
    readonly executable: boolean
  } | null>
}

export class PluginStore extends Context.Service<PluginStore, PluginStoreApi>()(
  "@outer/distro/PluginStore",
) {}

function buildRows(database: SqliteGatewayDatabaseService) {
  return database.db
    .select()
    .from(outerPluginBuilds)
    .all()
    .pipe(
      Effect.map(
        (rows): ReadonlyMap<string, PluginBuildRow> =>
          new Map(rows.map((row) => [row.pluginId, row])),
      ),
      Effect.orDie,
    )
}

export const pluginStoreLayer = Layer.effect(
  PluginStore,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const distribution = yield* ProductDistributionService
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const crypto = yield* Crypto.Crypto
    const platform = Layer.mergeAll(
      Layer.succeed(FileSystem, fileSystem),
      Layer.succeed(Path, path),
      Layer.succeed(Crypto.Crypto, crypto),
    )
    const root = path.join(
      path.dirname(database.path),
      "space-folders",
      "plugin-copies",
    )
    const rootOf = (checksum: string) => path.join(root, buildHex(checksum))
    const listed = (pluginId: string) =>
      distribution.plugins.find((plugin) => plugin.pluginJson.id === pluginId)

    const justPlaced = new Map<string, number>()
    const stamps = verifiedCopyStamps({
      fileSystem,
      path,
      copiesRoot: root,
    })

    const admit = (partial: string, checksum: string) =>
      Effect.gen(function* () {
        const artifact = yield* readPluginArtifact({
          artifactRoot: partial,
          expectedFingerprint: buildHex(checksum),
        })
        if (artifact.integrity.artifactFingerprint !== buildHex(checksum))
          return yield* new PluginBuildUnavailable({
            message: `A build named ${checksum} holds ${artifact.integrity.artifactFingerprint}.`,
          })
        const verifiedStamp = yield* stamps.stampOf(partial, artifact)
        yield* validatePluginArtifact(artifact, {
          builtIn: isBuiltInPluginArtifact({
            plugins: distribution.plugins,
            artifactFingerprint: artifact.integrity.artifactFingerprint,
          }),
        })
        const moved = yield* fileSystem.rename(partial, rootOf(checksum)).pipe(
          Effect.as(true),
          Effect.catch(() =>
            removeSealedTree(partial).pipe(
              Effect.provide(platform),
              Effect.as(false),
            ),
          ),
        )
        if (
          moved &&
          (yield* stamps.stampOf(rootOf(checksum), artifact)) === verifiedStamp
        )
          yield* stamps.record(buildHex(checksum), verifiedStamp)
        justPlaced.set(buildHex(checksum), yield* Clock.currentTimeMillis)
        return yield* Effect.void
      }).pipe(
        Effect.provide(Layer.merge(platform, nodeStreamingHashLayer)),
        Effect.tapError(() =>
          removeSealedTree(partial).pipe(
            Effect.provide(platform),
            Effect.ignore,
          ),
        ),
      )

    const cloneInto = (source: string, checksum: string) =>
      Effect.gen(function* () {
        const partial = `${rootOf(checksum)}.partial-${yield* crypto.randomUUIDv4}`
        yield* fileSystem.makeDirectory(root, { recursive: true })
        yield* cloneTree(source, partial)
        yield* admit(partial, checksum)
      })

    const present = (checksum: string) =>
      fileSystem
        .exists(rootOf(checksum))
        .pipe(Effect.orElseSucceed(() => false))

    const placements = makeKeyedPermits()

    const place: PluginStoreApi["place"] = (input) =>
      Effect.gen(function* () {
        if (yield* present(input.checksum)) return yield* Effect.void
        const entry = listed(input.pluginId)
        let refused: {
          readonly displayName: string
          readonly failure: { readonly message: string }
        } | null = null
        if (entry !== undefined && listedChecksum(entry) === input.checksum) {
          const fromListing = yield* Effect.gen(function* () {
            const artifact = distribution.resolvePluginArtifact
              ? yield* distribution.resolvePluginArtifact(entry)
              : entry
            if (listedChecksum(artifact) !== input.checksum) return false
            yield* cloneInto(artifact.sourceRoot, input.checksum)
            return true
          }).pipe(Effect.result)
          if (Result.isSuccess(fromListing) && fromListing.success)
            return yield* Effect.void
          if (Result.isFailure(fromListing))
            refused = {
              displayName: entry.pluginJson.displayName,
              failure: fromListing.failure,
            }
        }
        const peers = buildPeers.get(database.db)
        if (peers !== undefined) {
          const partial = `${rootOf(input.checksum)}.partial-${yield* crypto.randomUUIDv4}`
          yield* fileSystem.makeDirectory(root, { recursive: true })
          if (
            yield* peers.fetch({
              checksum: input.checksum,
              target: partial,
            })
          ) {
            return yield* admit(partial, input.checksum)
          }
        }
        if (refused !== null)
          yield* Effect.logWarning(
            "A plugin's build could not be downloaded.",
            { pluginId: input.pluginId, checksum: input.checksum },
            refused.failure,
          )
        return yield* new PluginBuildUnavailable({
          message:
            refused === null
              ? `No build of ${input.pluginId} at ${input.checksum} is on this computer, the marketplace or a paired computer.`
              : `${refused.displayName} could not be downloaded: ${refused.failure.message} No paired computer has it either.`,
        })
      }).pipe(
        Effect.provide(platform),
        Effect.mapError((cause) =>
          cause instanceof PluginBuildUnavailable
            ? cause
            : new PluginBuildUnavailable({
                message: `The build of ${input.pluginId} at ${input.checksum} could not be placed: ${cause instanceof Error ? cause.message : String(cause)}`,
              }),
        ),
        (placing) => placements.withPermit(input.checksum, placing),
      )

    const move: PluginStoreApi["move"] = (input) =>
      Effect.gen(function* () {
        const held = yield* database.db
          .select()
          .from(outerPluginBuilds)
          .where(eq(outerPluginBuilds.pluginId, input.pluginId))
          .get()
          .pipe(Effect.orDie)
        if (held?.checksum === input.checksum) return false
        const trusted = buildIsTrusted({
          listed: listed(input.pluginId),
          checksum: input.checksum,
          row: held,
        })
        const movedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        const values = {
          checksum: input.checksum,
          trusted,
          previousChecksum: held?.checksum ?? null,
          previousTrusted: held?.trusted ?? false,
          movedAt,
        }
        yield* database.db
          .insert(outerPluginBuilds)
          .values({ pluginId: input.pluginId, ...values })
          .onConflictDoUpdate({
            target: outerPluginBuilds.pluginId,
            set: values,
          })
          .pipe(Effect.orDie)
        yield* bumpPluginStoreRevision(database)
        return true
      })

    const collect: PluginStoreApi["collect"] = (input) =>
      Effect.gen(function* () {
        const names = yield* fileSystem
          .readDirectory(root)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const now = yield* Clock.currentTimeMillis
        let removed = 0
        for (const name of names) {
          if (name.includes(".partial-") || input.retain.has(name)) continue
          const placedAt = justPlaced.get(name)
          if (placedAt !== undefined && now - placedAt < JUST_PLACED_MS)
            continue
          yield* removeSealedTree(path.join(root, name)).pipe(
            Effect.provide(platform),
            Effect.tap(() =>
              Effect.sync(() => {
                removed += 1
              }),
            ),
            Effect.catch((cause) =>
              Effect.logWarning("plugin.build_not_collected", {
                build: name,
                cause: String(cause),
              }),
            ),
          )
        }
        return removed
      })

    return PluginStore.of({
      root,
      rootOf,
      rows: buildRows(database),
      installs: pluginInstallRows(database).pipe(Effect.orDie),
      listed,
      buildOf: (pluginId) =>
        Effect.gen(function* () {
          const rows = yield* buildRows(database)
          const installs = yield* pluginInstallRows(database).pipe(Effect.orDie)
          return pluginBuildTarget({
            listed: listed(pluginId),
            install: installs.get(pluginId),
            row: rows.get(pluginId),
            appMoved: false,
          })
        }),
      place,
      placeFolder: (input) =>
        Effect.gen(function* () {
          if (yield* present(input.checksum)) return
          yield* cloneInto(input.folder, input.checksum)
        }).pipe(
          Effect.provide(platform),
          Effect.mapError(
            (cause) =>
              new PluginBuildUnavailable({
                message: `The folder ${input.folder} could not be kept as a build of ${input.pluginId}: ${cause instanceof Error ? cause.message : String(cause)}`,
              }),
          ),
        ),
      move,
      collect,
      readBuildFile: (input) =>
        Effect.gen(function* () {
          const hex = buildHex(input.checksum)
          if (!/^[a-f0-9]{64}$/u.test(hex)) return null
          const root = path.join(rootOf(input.checksum))
          if (input.path === FLEET_PLUGIN_BUILD_LISTING_PATH) {
            const entries = yield* fileSystem.readDirectory(root, {
              recursive: true,
            })
            const files = yield* Effect.filter(entries, (entry) =>
              fileSystem
                .stat(path.join(root, entry))
                .pipe(Effect.map((info) => info.type === "File")),
            )
            const bytes = new TextEncoder().encode(
              JSON.stringify(
                files.map((entry) => entry.split(path.sep).join("/")),
              ),
            )
            return {
              bytes: bytes.subarray(
                input.offset,
                input.offset + input.maxBytes,
              ),
              totalBytes: bytes.byteLength,
              executable: false,
            }
          }
          const target = path.join(root, input.path)
          if (!target.startsWith(`${root}${path.sep}`)) return null
          const info = yield* fileSystem.stat(target)
          if (info.type !== "File") return null
          const totalBytes = Number(info.size)
          const wanted = Math.min(
            input.maxBytes,
            Math.max(0, totalBytes - input.offset),
          )
          const chunks =
            wanted === 0
              ? []
              : yield* fileSystem
                  .stream(target, {
                    offset: input.offset,
                    bytesToRead: wanted,
                  })
                  .pipe(Stream.runCollect)
          const bytes = new Uint8Array(wanted)
          let at = 0
          for (const chunk of chunks) {
            bytes.set(chunk, at)
            at += chunk.byteLength
          }
          return {
            bytes,
            totalBytes,
            executable: (info.mode & 0o111) !== 0,
          }
        }).pipe(Effect.orElseSucceed(() => null)),
    })
  }),
)
