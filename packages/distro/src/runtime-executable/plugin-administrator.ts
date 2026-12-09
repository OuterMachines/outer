import { pathToFileURL } from "node:url"
import type { PlaceAdministratorModule } from "@outer/services/place"
import * as Crypto from "@outer/utils/crypto"
import { Data, Effect, FileSystem, Path, Schema } from "effect"
import * as Hex from "effect/encoding/Hex"

const ADMINISTRATOR_MODULE_MAX_BYTES = 67_108_864
const PLUGIN_RECORD_MAX_BYTES = 16_777_216
const ADMINISTRATOR_FLAGS = [
  "--plugin-root",
  "--plugin-module",
  "--plugin-sha256",
  "--plugin-export",
] as const

export const PLUGIN_ADMINISTRATOR_USAGE =
  "usage: outer provision <command> --plugin-root <installed plugin folder> --plugin-module <file> --plugin-sha256 <digest> --plugin-export <name> [arguments]"

export class PluginAdministratorRefused extends Data.TaggedError(
  "PluginAdministratorRefused",
)<{ readonly message: string }> {}

const refused = (message: string) => new PluginAdministratorRefused({ message })

export const pluginAdministratorArguments = (
  module: PlaceAdministratorModule,
) => [
  "--plugin-root",
  module.pluginRoot,
  "--plugin-module",
  module.path,
  "--plugin-sha256",
  module.sha256,
  "--plugin-export",
  module.exportName,
]

const CommandSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,63}$/u),
)
const ModulePathSchema = Schema.String.check(
  Schema.isPattern(/^dist\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.mjs$/u),
)
const DigestSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
const ExportNameSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/u),
)

const IntegritySchema = Schema.Struct({
  files: Schema.Record(Schema.String, Schema.Struct({ sha256: Schema.String })),
})

const ContributionsSchema = Schema.Struct({
  contributes: Schema.Struct({
    placeDrivers: Schema.optional(
      Schema.Array(
        Schema.Struct({
          places: Schema.Array(
            Schema.Struct({
              administrator: Schema.optional(
                Schema.Struct({
                  command: Schema.String,
                  module: Schema.String,
                  exportName: Schema.String,
                }),
              ),
            }),
          ),
        }),
      ),
    ),
  }),
})

type AdministratorRun = (
  argv: ReadonlyArray<string>,
) => Effect.Effect<void, Error>

const ModuleExportsSchema = Schema.Record(Schema.String, Schema.Unknown)

const AdministratorRunSchema = Schema.declare<AdministratorRun>(
  (value): value is AdministratorRun => typeof value === "function",
)

const parseArguments = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const [command, ...rest] = argv
    const values: Array<string> = []
    for (const [index, flag] of ADMINISTRATOR_FLAGS.entries()) {
      const given = rest[index * 2]
      const value = rest[index * 2 + 1]
      if (given !== flag || value === undefined)
        return yield* refused(PLUGIN_ADMINISTRATOR_USAGE)
      values.push(value)
    }
    const decoded = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        command: CommandSchema,
        pluginRoot: Schema.String,
        path: ModulePathSchema,
        sha256: DigestSchema,
        exportName: ExportNameSchema,
      }),
    )({
      command,
      pluginRoot: values[0],
      path: values[1],
      sha256: values[2],
      exportName: values[3],
    }).pipe(Effect.mapError(() => refused(PLUGIN_ADMINISTRATOR_USAGE)))
    return {
      ...decoded,
      rest: rest.slice(ADMINISTRATOR_FLAGS.length * 2),
    }
  })

const readBounded = (file: string, limit: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const info = yield* fs.stat(file)
    if (info.type !== "File" || Number(info.size) > limit)
      return yield* refused(`${file} is not a file Outer reads for setup.`)
    return yield* fs.readFile(file)
  })

const readJson = <A>(
  file: string,
  schema: Schema.Codec<A, unknown>,
  what: string,
) =>
  readBounded(file, PLUGIN_RECORD_MAX_BYTES).pipe(
    Effect.map((bytes) => new TextDecoder().decode(bytes)),
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown)),
    ),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(() =>
      refused(`The installed plugin's ${what} at ${file} could not be read.`),
    ),
  )

export const runPluginAdministrator = (argv: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const crypto = yield* Crypto.Crypto
      const given = yield* parseArguments(argv)
      if (!path.isAbsolute(given.pluginRoot))
        return yield* refused(PLUGIN_ADMINISTRATOR_USAGE)
      const root = yield* fs.realPath(given.pluginRoot)
      const integrity = yield* readJson(
        path.join(root, "integrity.json"),
        IntegritySchema,
        "integrity record",
      )
      if (integrity.files[given.path]?.sha256 !== given.sha256)
        return yield* refused(
          `The installed plugin at ${root} records another digest for ${given.path} than the one this setup was asked to run.`,
        )
      const contributions = yield* readJson(
        path.join(root, "contributions.json"),
        ContributionsSchema,
        "declarations",
      )
      const declared = (contributions.contributes.placeDrivers ?? []).some(
        (driver) =>
          driver.places.some(
            (place) =>
              place.administrator?.command === given.command &&
              place.administrator.module === given.path &&
              place.administrator.exportName === given.exportName,
          ),
      )
      if (!declared)
        return yield* refused(
          `The installed plugin at ${root} declares no setup command called ${given.command} in ${given.path}.`,
        )
      const source = yield* fs.realPath(path.join(root, given.path))
      if (!source.startsWith(`${root}${path.sep}`))
        return yield* refused(
          `${given.path} leads outside the installed plugin at ${root}.`,
        )
      const bytes = yield* readBounded(source, ADMINISTRATOR_MODULE_MAX_BYTES)
      const digest = Hex.encode(yield* crypto.digest("SHA-256", bytes))
      if (digest !== given.sha256)
        return yield* refused(
          `${source} does not hold the file its plugin's integrity record names, so it was not run.`,
        )
      const copied = path.join(
        yield* fs.makeTempDirectoryScoped({ prefix: "outer-administrator-" }),
        "administrator.mjs",
      )
      yield* fs.writeFile(copied, bytes, { mode: 0o600 })
      const loaded = yield* Effect.tryPromise({
        try: () => import(pathToFileURL(copied).href),
        catch: () =>
          refused(`The plugin's setup command in ${given.path} did not load.`),
      }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ModuleExportsSchema)),
        Effect.mapError(() =>
          refused(`The plugin's setup command in ${given.path} did not load.`),
        ),
      )
      const run = yield* Schema.decodeUnknownEffect(AdministratorRunSchema)(
        loaded[given.exportName],
      ).pipe(
        Effect.mapError(() =>
          refused(
            `${given.path} exports no setup command named ${given.exportName}.`,
          ),
        ),
      )
      const effect = run(given.rest)
      if (!Effect.isEffect(effect))
        return yield* refused(
          `The setup command ${given.exportName} did not return a runnable step.`,
        )
      return yield* effect
    }),
  )
