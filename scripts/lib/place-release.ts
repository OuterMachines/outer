import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto"
import { Effect, FileSystem, Path, Schema } from "effect"
import { run } from "#outer-local-release-build"

const PLACE_TARGETS = [
  { platform: "darwin", arch: "arm64" },
  { platform: "darwin", arch: "x64" },
  { platform: "linux", arch: "arm64" },
  { platform: "linux", arch: "x64" },
] as const

const CatalogSchema = Schema.Struct({
  targets: Schema.Array(Schema.Struct({ target: Schema.String })),
})

export type PlaceSigningKey = {
  readonly privateKeyPem: string
  readonly publicKeyPem: string
  readonly sha256: string
}

export const signingKeySha256 = (key: KeyObject | string) =>
  createHash("sha256")
    .update(
      (typeof key !== "string" && key.type === "public"
        ? key
        : createPublicKey(key)
      ).export({ type: "spki", format: "der" }),
    )
    .digest("hex")

export const makePlaceSigningKey = Effect.sync((): PlaceSigningKey => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 3072 })
  return {
    privateKeyPem: pair.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
    publicKeyPem: pair.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    sha256: signingKeySha256(pair.publicKey),
  }
})

export const placeReleaseFolder = (feedRoot: string, version: string) =>
  `${feedRoot.replace(/\/$/u, "")}/download/outer-v${version}`

export const publishPlaceRelease = (input: {
  readonly repoRoot: string
  readonly gatewayRoot: string
  readonly folder: string
  readonly workRoot: string
  readonly signingKey: PlaceSigningKey
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const catalog = yield* fs
      .readFileString(
        path.join(input.gatewayRoot, "manifest", "release-catalog.json"),
      )
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(CatalogSchema)),
        ),
      )
    const compiled = new Set(catalog.targets.map((entry) => entry.target))
    const targets = PLACE_TARGETS.filter((target) =>
      compiled.has(`bun-${target.platform}-${target.arch}`),
    )
    const keys = path.join(input.workRoot, "place-signing")
    yield* fs.makeDirectory(keys, { recursive: true, mode: 0o700 })
    yield* fs.makeDirectory(input.folder, { recursive: true })
    const privateKey = path.join(keys, "native-private.pem")
    const publicKey = path.join(input.folder, "native-signing-public.pem")
    yield* fs.writeFileString(privateKey, input.signingKey.privateKeyPem, {
      mode: 0o600,
    })
    yield* fs.writeFileString(publicKey, input.signingKey.publicKeyPem)
    yield* fs.copyFile(
      path.join(input.repoRoot, "products", "docs", "public", "install.sh"),
      path.join(input.folder, "install.sh"),
    )
    for (const target of targets) {
      yield* run(
        `Building the place package for ${target.platform}-${target.arch}`,
        "bun",
        [
          "--conditions=development",
          "scripts/build-place-archive.mjs",
          "--release-root",
          input.gatewayRoot,
          "--platform",
          target.platform,
          "--arch",
          target.arch,
          "--output-dir",
          input.folder,
        ],
        { cwd: input.repoRoot, purpose: "artifact_builder" },
      )
      const archive = path.join(
        input.folder,
        `outer-place-${target.platform}-${target.arch}.tar.gz`,
      )
      for (const file of [archive, `${archive}.manifest.json`])
        yield* run(
          `Signing ${path.basename(file)}`,
          "openssl",
          ["dgst", "-sha256", "-sign", privateKey, "-out", `${file}.sig`, file],
          { cwd: input.repoRoot, purpose: "artifact_builder" },
        )
    }
    yield* fs.remove(keys, { recursive: true, force: true })
    return targets.map((target) => `${target.platform}-${target.arch}`)
  })
