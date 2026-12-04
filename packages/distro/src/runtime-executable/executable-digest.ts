import { CryptoHasher } from "bun"
import { isHostedBootContract } from "@outer/gate/substrate"
import { Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

const DigestReceiptSchema = Schema.fromJsonString(
  Schema.Struct({ stamp: Schema.String, digest: Schema.String }),
)

const decodeDigestReceipt = Schema.decodeUnknownEffect(DigestReceiptSchema)
const encodeDigestReceipt = Schema.encodeEffect(DigestReceiptSchema)

const receiptRoot = Effect.gen(function* () {
  if (isHostedBootContract(process.env.OUTER_BOOT_ENV_CONTRACT?.trim() ?? ""))
    return Option.none<string>()
  if (process.env.OUTER_GATEWAY_RELEASE_ROOT?.trim())
    return Option.none<string>()
  const path = yield* Path
  const runtimeRoot = process.env.OUTER_RUNTIME_ROOT?.trim()
  if (runtimeRoot)
    return Option.some(
      path.join(runtimeRoot, "process-executables", "digest-receipts"),
    )
  const home = process.env.HOME?.trim()
  return home
    ? Option.some(path.join(home, ".cache", "outer", "executable-digests"))
    : Option.none<string>()
})

const receiptName = (targetPath: string) =>
  new CryptoHasher("sha256").update(targetPath).digest("hex")

const fileStamp = (targetPath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const info = yield* fileSystem.stat(targetPath)
    return [
      info.size,
      Option.match(info.mtime, {
        onNone: () => "",
        onSome: (mtime) => mtime.getTime(),
      }),
      Option.getOrElse(info.ino, () => ""),
    ].join(":")
  })

export const digestOncePerFileVersion = <E, R>(input: {
  readonly targetPath: string
  readonly digest: Effect.Effect<string, E, R>
}) =>
  Effect.gen(function* () {
    const root = yield* receiptRoot
    if (Option.isNone(root)) return yield* input.digest
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const stamp = yield* fileStamp(input.targetPath)
    const receipt = path.join(root.value, receiptName(input.targetPath))
    const known = yield* fileSystem
      .readFileString(receipt)
      .pipe(Effect.flatMap(decodeDigestReceipt), Effect.option)
    if (Option.isSome(known) && known.value.stamp === stamp)
      return known.value.digest
    const digest = yield* input.digest
    yield* Effect.gen(function* () {
      yield* fileSystem.makeDirectory(root.value, { recursive: true })
      const written = yield* encodeDigestReceipt({ stamp, digest })
      const partial = `${receipt}.${process.pid}`
      yield* fileSystem.writeFileString(partial, written)
      yield* fileSystem.rename(partial, receipt)
    }).pipe(Effect.ignore)
    return digest
  })

export const removeOtherExecutableCopies = (currentDigest: string) =>
  Effect.gen(function* () {
    const runtimeRoot = process.env.OUTER_RUNTIME_ROOT?.trim()
    if (!runtimeRoot) return
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const copiesRoot = path.join(runtimeRoot, "process-executables")
    for (const name of yield* fileSystem.readDirectory(copiesRoot)) {
      if (name === currentDigest || !/^[0-9a-f]{64}$/u.test(name)) continue
      yield* fileSystem.remove(path.join(copiesRoot, name), {
        recursive: true,
        force: true,
      })
      yield* fileSystem.remove(
        path.join(
          copiesRoot,
          "digest-receipts",
          receiptName(path.join(copiesRoot, name, ".runtime")),
        ),
        { force: true },
      )
    }
  })
