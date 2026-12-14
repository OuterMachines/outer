import { createHash } from "node:crypto"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  LEAD_WRITE_SCHEMA,
  LeadContentAddressSchema,
  leadOwnerId,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Crypto } from "@outer/utils/crypto"
import { desc, eq } from "drizzle-orm"
import {
  Clock,
  Effect,
  FileSystem,
  Option,
  Path,
  PubSub,
  Schema,
  Stream,
} from "effect"
import { NO_DUE_TIME, roundsOnTableWrites } from "#outer/database/table-writes"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import {
  LeadContentChannelFailure,
  LeadContentChannels,
} from "#outer/lead/lead-content-channels"
import {
  isOwnerSyncingTip,
  tipSyncDoneHub,
} from "#outer/lead/lead-sync-signals"
import { outerLeadTerms } from "#outer/lead/lead-schema"
import { PluginIntegritySchema } from "#outer/plugins/artifact-schemas"
import { artifactFingerprintFor } from "#outer/plugins/artifact-validator"
import { sourcePluginFingerprint } from "#outer/plugins/source-plugin-artifact"
import { boundPluginStore } from "#outer/plugins/loaded-plugins-service"
import { personIsGatewayAdmin } from "#outer/plugins/plugin-install-list"
import {
  buildHex,
  offerPluginBuildContent,
  pluginBuildTarget,
} from "#outer/plugins/plugin-store"

const FileEntry = Schema.Struct({
  name: Schema.NonEmptyString,
  address: LeadContentAddressSchema,
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  executable: Schema.Boolean,
})
type FileEntry = typeof FileEntry.Type
const decodeFiles = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(FileEntry)),
)
const decodeOffer = Schema.decodeUnknownOption(
  Schema.Struct({
    schema: Schema.Literal("outer.plugin-build.v1"),
    manifest: LeadContentAddressSchema,
  }),
)
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024
const keyOf = (checksum: string) => `plugin/${checksum}/build`
const invalid = (message: string) => Effect.fail(new Error(message))
const digest = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`
const validName = (name: string) =>
  !name.includes("\\") &&
  !name.includes("\0") &&
  !/^[A-Za-z]:/u.test(name) &&
  name.split("/").every((part) => part !== "" && part !== "." && part !== "..")

export const startPluginBuildContent = (follow: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const store = yield* boundPluginStore
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const crypto = yield* Crypto
    const clients = yield* LeadClients
    const signer = yield* LeadSigner
    const content = yield* LeadContentChannels

    const readIntegrity = (root: string, checksum: string) =>
      Effect.gen(function* () {
        const source = path.join(root, "integrity.json")
        if (
          (yield* fs.realPath(source)) !==
          path.join(yield* fs.realPath(root), "integrity.json")
        )
          return yield* invalid(
            "A plugin integrity document cannot be a symbolic link.",
          )
        const info = yield* fs.stat(source)
        if (info.type !== "File" || Number(info.size) > MAX_MANIFEST_BYTES)
          return yield* invalid("The plugin integrity document is invalid.")
        const integrity = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(PluginIntegritySchema),
        )(yield* fs.readFileString(source))
        if (
          integrity.artifactFingerprint !== buildHex(checksum) ||
          (yield* artifactFingerprintFor(integrity)) !== buildHex(checksum)
        )
          return yield* invalid(
            "The integrity document belongs to a different plugin build.",
          )
        return integrity
      }).pipe(Effect.provideService(Crypto, crypto))

    const checkFiles = (
      root: string,
      checksum: string,
      files: ReadonlyArray<FileEntry>,
    ) =>
      Effect.gen(function* () {
        const held = Object.fromEntries(
          files.map((file) => [
            file.name,
            { sha256: buildHex(file.address), bytes: file.size },
          ]),
        )
        if (
          Object.keys(held).length !== files.length ||
          files.some((file) => !validName(file.name))
        )
          return yield* invalid(
            "The plugin build has duplicate or invalid file names.",
          )
        if (Object.hasOwn(held, "integrity.json")) {
          const integrity = yield* readIntegrity(root, checksum)
          if (
            Object.keys(integrity.files).length !== files.length - 1 ||
            Object.entries(integrity.files).some(
              ([name, file]) =>
                name === "integrity.json" ||
                held[name]?.sha256 !== file.sha256 ||
                held[name]?.bytes !== file.bytes,
            )
          )
            return yield* invalid(
              "The files do not match the prepared plugin build.",
            )
        } else if (
          (yield* sourcePluginFingerprint(held)) !== buildHex(checksum)
        ) {
          return yield* invalid(
            "The files do not match the source plugin build.",
          )
        }
        return yield* Effect.void
      }).pipe(Effect.provideService(Crypto, crypto))

    const current = (owner: LeadOwner, checksum: string) =>
      Effect.gen(function* () {
        const answer = yield* clients
          .of(owner)
          .read({ keys: [keyOf(checksum)] })
        if (answer.outcome !== "read")
          return yield* invalid("The lead did not answer for the plugin build.")
        return answer.objects[0]
      })

    const put = <E>(
      owner: LeadOwner,
      address: string,
      size: number,
      read: (offset: number, length: number) => Effect.Effect<Uint8Array, E>,
    ) =>
      Effect.gen(function* () {
        const held = yield* content.put(owner, { address, size, read })
        if (held.outcome !== "held" || !held.complete)
          return yield* invalid("The lead could not keep the plugin build.")
        return yield* Effect.void
      })

    const publish = (owner: LeadOwner, checksum: string) =>
      Effect.gen(function* () {
        const before = yield* current(owner, checksum)
        const root = yield* fs.realPath(store.rootOf(checksum))
        if (
          root !== path.join(yield* fs.realPath(store.root), buildHex(checksum))
        )
          return yield* invalid("The plugin build is outside the store.")
        const entries: FileEntry[] = []
        const names = (yield* fs.exists(path.join(root, "integrity.json")))
          ? [
              ...Object.keys((yield* readIntegrity(root, checksum)).files),
              "integrity.json",
            ]
          : [...(yield* fs.readDirectory(root, { recursive: true }))]
        for (const name of names.sort()) {
          if (!validName(name))
            return yield* invalid("A plugin path is invalid.")
          const source = path.join(root, name)
          if ((yield* fs.realPath(source)) !== source)
            return yield* invalid(
              "A plugin build cannot share a symbolic link.",
            )
          const info = yield* fs.stat(source)
          if (info.type === "Directory") continue
          if (info.type !== "File")
            return yield* invalid("A plugin build contains a special file.")
          const hash = createHash("sha256")
          yield* fs.stream(source).pipe(
            Stream.runForEach((bytes) =>
              Effect.sync(() => {
                hash.update(bytes)
              }),
            ),
          )
          entries.push({
            name,
            address: `sha256:${hash.digest("hex")}`,
            size: Number(info.size),
            executable: (info.mode & 0o111) !== 0,
          })
        }
        yield* checkFiles(root, checksum, entries)
        const manifest = new TextEncoder().encode(JSON.stringify(entries))
        if (manifest.byteLength > MAX_MANIFEST_BYTES)
          return yield* invalid("The plugin build's file list is too large.")
        const address = digest(manifest)
        const offered = decodeOffer(before?.value)
        yield* Effect.forEach(
          entries,
          (file) =>
            Effect.gen(function* () {
              const held = yield* content.probe(owner, {
                address: file.address,
                size: file.size,
              })
              if (held.outcome === "held" && held.complete) return
              yield* Effect.scoped(
                Effect.gen(function* () {
                  const source = yield* fs.open(path.join(root, file.name))
                  yield* put(owner, file.address, file.size, (offset, length) =>
                    Effect.gen(function* () {
                      yield* source.seek(BigInt(offset), "start")
                      const bytes = new Uint8Array(length)
                      let filled = 0
                      while (filled < length) {
                        const read = yield* source.read(bytes.subarray(filled))
                        if (read === 0)
                          return yield* invalid("The plugin file ended early.")
                        filled += read
                      }
                      return bytes
                    }),
                  )
                }),
              )
            }),
          { concurrency: 4, discard: true },
        )
        yield* put(owner, address, manifest.byteLength, (offset, length) =>
          Effect.succeed(manifest.subarray(offset, offset + length)),
        )
        if (Option.isSome(offered) && offered.value.manifest === address)
          return yield* Effect.void
        const write = yield* signer.write({
          schema: LEAD_WRITE_SCHEMA,
          author: yield* clients.computer,
          owner,
          key: keyOf(checksum),
          expected: before?.version ?? null,
          value: { schema: "outer.plugin-build.v1", manifest: address },
          content: [address],
          writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
        const answer = yield* clients.of(owner).write({ write })
        if (answer.outcome !== "written")
          return yield* invalid("The lead did not record the plugin build.")
        return yield* Effect.void
      })

    const receive = <E>(
      owner: LeadOwner,
      address: string,
      size: number | undefined,
      write: (bytes: Uint8Array) => Effect.Effect<void, E>,
    ) =>
      Effect.gen(function* () {
        const hash = createHash("sha256")
        let received = 0
        const limit = size ?? MAX_MANIFEST_BYTES
        const answer = yield* content.get<Error | E>(owner, {
          address,
          offset: 0,
          sized: (length) =>
            length > limit || (size !== undefined && length !== size)
              ? invalid("A plugin file has the wrong size.")
              : Effect.void,
          write: (bytes) =>
            Effect.gen(function* () {
              received += bytes.byteLength
              if (received > limit)
                return yield* invalid(
                  "A plugin file exceeded its declared size.",
                )
              hash.update(bytes)
              return yield* write(bytes)
            }),
        })
        if (
          answer.outcome !== "content" ||
          (size !== undefined && size !== received) ||
          `sha256:${hash.digest("hex")}` !== address
        )
          return yield* invalid(
            "The plugin content did not arrive at its declared address.",
          )
        return yield* Effect.void
      })

    yield* offerPluginBuildContent(database, {
      fetch: ({ pluginId, checksum, target }) =>
        Effect.gen(function* () {
          if (!Schema.is(LeadContentAddressSchema)(checksum)) return false
          const install = (yield* store.installs).get(pluginId)
          if (
            !install?.installed ||
            !(yield* personIsGatewayAdmin(database, install.decidedBy))
          )
            return false
          const owner = personRef(install.decidedBy)
          const offered = decodeOffer((yield* current(owner, checksum))?.value)
          if (Option.isNone(offered)) return false
          const chunks: string[] = []
          const decoder = new TextDecoder("utf-8", { fatal: true })
          yield* receive(owner, offered.value.manifest, undefined, (bytes) =>
            Effect.try(() => {
              chunks.push(decoder.decode(bytes, { stream: true }))
            }),
          )
          chunks.push(yield* Effect.try(() => decoder.decode()))
          const files = yield* decodeFiles(chunks.join(""))
          yield* fs.makeDirectory(target, { mode: 0o700 })
          const save = (file: FileEntry) =>
            Effect.gen(function* () {
              if (!validName(file.name))
                return yield* invalid("A plugin path is invalid.")
              const destination = path.join(target, file.name)
              yield* fs.makeDirectory(path.dirname(destination), {
                recursive: true,
              })
              return yield* Effect.scoped(
                Effect.gen(function* () {
                  const sink = yield* fs.open(destination, {
                    flag: "wx",
                    mode: file.executable ? 0o700 : 0o600,
                  })
                  yield* receive(owner, file.address, file.size, (bytes) =>
                    sink.writeAll(bytes),
                  )
                }),
              )
            })
          const integrity = files.find((file) => file.name === "integrity.json")
          if (integrity !== undefined) {
            if (integrity.size > MAX_MANIFEST_BYTES)
              return yield* invalid(
                "The plugin integrity document is too large.",
              )
            yield* save(integrity)
          }
          yield* checkFiles(target, checksum, files)
          yield* Effect.forEach(
            files.filter((file) => file !== integrity),
            save,
            { concurrency: 4, discard: true },
          )
          yield* Effect.logInfo(
            "This computer received a plugin build from its lead.",
            { code: "plugin_build_received", pluginId, checksum },
          )
          return true
        }).pipe(
          Effect.timeout("5 minutes"),
          Effect.onError(() =>
            fs
              .remove(target, { recursive: true, force: true })
              .pipe(Effect.ignore),
          ),
          Effect.catch((cause) =>
            Effect.logWarning(
              "A plugin build could not be fetched from this person's lead.",
              { pluginId, checksum, cause: String(cause) },
            ).pipe(Effect.as(false)),
          ),
        ),
    })

    const marketplace = Option.getOrUndefined(
      yield* Effect.serviceOption(ProductDistributionService),
    )?.marketplace
    const refreshed =
      marketplace === undefined
        ? undefined
        : yield* PubSub.subscribe(marketplace.refreshed)
    const tipDone = yield* PubSub.subscribe(yield* tipSyncDoneHub(database))
    const wake =
      refreshed === undefined
        ? PubSub.take(tipDone).pipe(Effect.asVoid)
        : Effect.raceFirst(
            PubSub.take(refreshed).pipe(Effect.asVoid),
            PubSub.take(tipDone).pipe(Effect.asVoid),
          )
    let awaitingListing = new Map<string, string>()
    const published = new Map<string, string>()
    let retry = 0
    const round = Effect.gen(function* () {
      const installs = yield* store.installs
      const rows = yield* store.rows
      let missing = false
      let retryPublish = false
      const pending = new Map<string, string>()
      let syncingTip = false
      const active = new Set<string>()
      const unreachedOwners = new Set<string>()
      for (const install of installs.values()) {
        if (!install.installed) continue
        const installOwnerId = leadOwnerId(personRef(install.decidedBy))
        if (yield* isOwnerSyncingTip(database, installOwnerId)) {
          syncingTip = true
          retryPublish = true
          continue
        }
        const pluginId = install.pluginId
        const listed = store.listed(pluginId)
        const row = rows.get(pluginId)
        const target = pluginBuildTarget({
          listed,
          install,
          row,
          appMoved: false,
        })
        if (
          listed?.marketplace !== undefined &&
          install.wantedChecksum !== null &&
          target !== install.wantedChecksum
        )
          pending.set(pluginId, install.wantedChecksum)
        if (target !== null && row?.checksum !== target) missing = true
        if (row === undefined) continue
        const builds = new Set<string>()
        if (
          listed?.marketplace !== undefined &&
          row.trusted &&
          row.checksum === target
        )
          builds.add(row.checksum)
        if (
          install.wantedChecksum !== null &&
          (row.checksum === install.wantedChecksum ||
            row.previousChecksum === install.wantedChecksum)
        )
          builds.add(install.wantedChecksum)
        if (builds.size === 0) continue
        const owner = personRef(install.decidedBy)
        const id = leadOwnerId(owner)
        const [term] = yield* database.db
          .select({ lead: outerLeadTerms.lead, term: outerLeadTerms.term })
          .from(outerLeadTerms)
          .where(eq(outerLeadTerms.owner, id))
          .orderBy(desc(outerLeadTerms.term))
          .limit(1)
        if (term === undefined) {
          retryPublish = true
          continue
        }
        for (const checksum of builds) {
          if (!Schema.is(LeadContentAddressSchema)(checksum)) continue
          const key = `${id}/${pluginId}/${checksum}`
          active.add(key)
          const version = `${term.lead}/${term.term}`
          if (published.get(key) === version) continue
          if (!(yield* personIsGatewayAdmin(database, install.decidedBy)))
            continue
          if (unreachedOwners.has(id)) {
            retryPublish = true
            continue
          }
          const sent = yield* publish(owner, checksum).pipe(
            Effect.timeout("5 minutes"),
            Effect.as(true),
            Effect.catch((cause) => {
              if (
                cause instanceof LeadContentChannelFailure ||
                ("_tag" in cause && cause._tag === "TimeoutError")
              )
                unreachedOwners.add(id)
              return Effect.logWarning(
                "A plugin build could not reach this person's lead. This computer will try again.",
                { pluginId, checksum, cause: String(cause) },
              ).pipe(Effect.as(false))
            }),
          )
          if (sent) published.set(key, version)
          else retryPublish = true
        }
      }
      for (const key of published.keys())
        if (!active.has(key)) published.delete(key)
      if (missing && !syncingTip) yield* follow
      const needsListing = [...pending].some(
        ([id, checksum]) => awaitingListing.get(id) !== checksum,
      )
      awaitingListing = pending
      if (needsListing && marketplace !== undefined) yield* marketplace.refresh
      if (!missing && !retryPublish) {
        retry = 0
        return NO_DUE_TIME
      }
      retry = Math.min(retry + 1, 6)
      return (yield* Clock.currentTimeMillis) + 1000 * 2 ** retry
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "This computer could not check the plugin builds it shares.",
          { cause: String(cause) },
        ).pipe(
          Effect.andThen(Clock.currentTimeMillis),
          Effect.map((now) => now + 10000),
        ),
      ),
    )
    yield* roundsOnTableWrites({
      database,
      tables: [
        "outer_plugin_installs",
        "outer_plugin_builds",
        "outer_lead_terms",
      ],
      round,
      wake,
      spacingMillis: 500,
    }).pipe(Effect.forkScoped)
  })
