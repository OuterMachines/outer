import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { cloneTree } from "@outer/services/clone-tree"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"
import { eq } from "drizzle-orm"
import { Clock, Context, Data, Effect, Layer, Result } from "effect"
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
  const askedSinceItMoved =
    install !== undefined &&
    row !== undefined &&
    install.decidedAt > row.movedAt
  if (listed === undefined)
    return row === undefined
      ? wanted
      : wanted !== null && askedSinceItMoved
        ? wanted
        : row.checksum
  const newest = listedChecksum(listed)
  if (input.appMoved) return newest
  if (listed.marketplace === undefined)
    return wanted !== null && wanted === row?.checksum ? wanted : newest
  if (wanted === null) return row?.checksum ?? newest
  if (wanted === newest || wanted === row?.checksum) return wanted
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

type PluginBuildContentApi = {
  readonly fetch: (input: {
    readonly pluginId: string
    readonly checksum: string
    readonly target: string
  }) => Effect.Effect<boolean>
}

const buildContent = new WeakMap<object, PluginBuildContentApi>()

export function offerPluginBuildContent(
  database: SqliteGatewayDatabaseService,
  content: PluginBuildContentApi,
) {
  return Effect.sync(() => {
    buildContent.set(database.db, content)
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
    readonly decisionAt?: string
  }) => Effect.Effect<boolean>
  readonly collect: (input: {
    readonly retain: ReadonlySet<string>
  }) => Effect.Effect<number>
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

    const admit = (partial: string, checksum: string, pluginId?: string) =>
      Effect.gen(function* () {
        const artifact = yield* readPluginArtifact({
          artifactRoot: partial,
          expectedFingerprint: buildHex(checksum),
        })
        if (pluginId !== undefined && artifact.manifest.id !== pluginId)
          return yield* new PluginBuildUnavailable({
            message: "The received build belongs to a different plugin.",
          })
        if (artifact.integrity.artifactFingerprint !== buildHex(checksum))
          return yield* new PluginBuildUnavailable({
            message: `A build named ${checksum} holds ${artifact.integrity.artifactFingerprint}.`,
          })
        const expected = pluginId === undefined ? undefined : listed(pluginId)
        if (
          expected !== undefined &&
          listedChecksum(expected) === checksum &&
          canonicalJson(expected.integrity.build ?? null) !==
            canonicalJson(artifact.integrity.build ?? null)
        )
          return yield* new PluginBuildUnavailable({
            message:
              "The received build metadata differs from this computer’s plugin listing.",
          })
        const verifiedStamp = yield* stamps.stampOf(partial, artifact)
        yield* validatePluginArtifact(artifact, {
          builtIn: isBuiltInPluginArtifact({
            plugins: distribution.plugins,
            artifactFingerprint: artifact.integrity.artifactFingerprint,
          }),
        })
        let moved = false
        const renamed = yield* fileSystem
          .rename(partial, rootOf(checksum))
          .pipe(Effect.result)
        if (renamed._tag === "Success") {
          moved = true
        } else if (!(yield* fileSystem.exists(rootOf(checksum)))) {
          return yield* new PluginBuildUnavailable({
            message: `The received plugin build could not be moved into place: ${String(renamed.failure)}`,
          })
        }
        if (
          moved &&
          (yield* stamps.stampOf(rootOf(checksum), artifact)) === verifiedStamp
        )
          yield* stamps.record(buildHex(checksum), verifiedStamp)
        justPlaced.set(buildHex(checksum), yield* Clock.currentTimeMillis)
        return yield* Effect.void
      }).pipe(
        Effect.provide(Layer.merge(platform, nodeStreamingHashLayer)),
        Effect.onExit(() =>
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
        const content = buildContent.get(database.db)
        if (content !== undefined) {
          const partial = `${rootOf(input.checksum)}.partial-${yield* crypto.randomUUIDv4}`
          yield* fileSystem.makeDirectory(root, { recursive: true })
          if (
            yield* content.fetch({
              pluginId: input.pluginId,
              checksum: input.checksum,
              target: partial,
            })
          ) {
            return yield* admit(partial, input.checksum, input.pluginId)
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
              ? `No build of ${input.pluginId} at ${input.checksum} is on this computer, the marketplace or the lead.`
              : `${refused.displayName} could not be downloaded: ${refused.failure.message} The lead could not provide it either.`,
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
        const movedAt =
          input.decisionAt ??
          new Date(yield* Clock.currentTimeMillis).toISOString()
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
    })
  }),
)
