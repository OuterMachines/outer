import type { RuntimeExecutablePlatformConfig } from "@outer/services/runtime-executable/service"
import {
  type RuntimeExecutableInternalMode,
  RuntimeExecutableInternalModeSchema,
} from "@outer/services/runtime-executable/types"
import * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner"
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem"
import * as BunPath from "@effect/platform-bun/BunPath"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { CryptoHasher } from "bun"
import { Effect, Layer, Option } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { digestOncePerFileVersion } from "#outer/runtime-executable/executable-digest"
import {
  currentRuntimeExecutableIdentity,
  isCompiledRuntimeExecutable,
} from "#outer/runtime-executable/identity"

const EXECUTABLE_DIGEST_CHUNK_BYTES = 1024 * 1024

const INTERNAL_EXECUTABLE_NAMES = {
  "invocation-runtime": "Outer Worker",
  "managed-app": "Outer Managed",
  "local-computer": "Outer Computer",
  "sandbox-bridge": "Outer Bridge",
  "plugin-host": "Outer Plugin",
} as const satisfies Readonly<Record<RuntimeExecutableInternalMode, string>>

/** Narrow platform ownership of the current executable byte path. */
export function currentRuntimeExecutablePath(): string {
  return process.execPath
}

/** Streams the current executable through one incremental identity digest. */
export function readCurrentRuntimeExecutableSha256(): Promise<`sha256:${string}`> {
  const executablePath = currentRuntimeExecutablePath()
  return Effect.runPromise(
    digestOncePerFileVersion({
      targetPath: executablePath,
      digest: Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem
          const file = yield* fs.open(executablePath, { flag: "r" })
          const hasher = new CryptoHasher("sha256")
          const buffer = new Uint8Array(EXECUTABLE_DIGEST_CHUNK_BYTES)
          for (;;) {
            const count = yield* file.read(buffer)
            if (count === 0) break
            hasher.update(buffer.subarray(0, count))
          }
          return hasher.digest("hex")
        }),
      ),
    }).pipe(
      Effect.map((digest) => `sha256:${digest}` as const),
      Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
    ),
  )
}

function firstRun(executable: string, args: ReadonlyArray<string>) {
  return Effect.scoped(
    Effect.gen(function* () {
      const environmentProjection =
        yield* makeRuntimeExecutableEnvironmentProjection({
          projectionClass: "confinement_provider_host",
          launchDeclaration: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
        })
      const run = yield* spawnProjectedCommand(
        makeProjectedCommand(executable, args, {
          environmentProjection,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }),
      )
      yield* run.exitCode
    }),
  ).pipe(
    Effect.provide(
      BunChildProcessSpawner.layer.pipe(
        Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
      ),
    ),
    Effect.ignore,
    Effect.forkDetach,
  )
}

type ExecutableCopies = {
  readonly aliases: Partial<Record<RuntimeExecutableInternalMode, string>>
  readonly copy: string | undefined
}

function runtimeExecutableInternalAliases(
  executablePath: string,
  firstRunArguments: ReadonlyArray<string>,
  knownExecutableSha256?: `sha256:${string}`,
) {
  return Effect.gen(function* () {
    const runtimeRoot = process.env.OUTER_RUNTIME_ROOT?.trim()
    if (!runtimeRoot)
      return { aliases: {}, copy: undefined } satisfies ExecutableCopies

    const fileSystem = yield* FileSystem
    const path = yield* Path
    const digestExecutable = (targetPath: string) =>
      digestOncePerFileVersion({
        targetPath,
        digest: Effect.scoped(
          Effect.gen(function* () {
            const file = yield* fileSystem.open(targetPath, { flag: "r" })
            const hasher = new CryptoHasher("sha256")
            const buffer = new Uint8Array(EXECUTABLE_DIGEST_CHUNK_BYTES)
            for (;;) {
              const count = yield* file.read(buffer)
              if (count === 0) break
              hasher.update(buffer.subarray(0, count))
            }
            return hasher.digest("hex")
          }),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new Error("Unable to fingerprint the runtime executable.", {
                cause,
              }),
          ),
        ),
      })
    const executableDigest = knownExecutableSha256
      ? knownExecutableSha256.slice("sha256:".length)
      : yield* digestExecutable(executablePath)
    const aliasRoot = path.join(
      runtimeRoot,
      "process-executables",
      executableDigest,
    )
    yield* fileSystem.makeDirectory(aliasRoot, { recursive: true })
    const canonicalPath = path.join(aliasRoot, ".runtime")
    const executableInfo = yield* fileSystem.stat(executablePath)
    const canonicalInfoOption = yield* fileSystem
      .stat(canonicalPath)
      .pipe(Effect.option)
    const canonicalValid =
      Option.isSome(canonicalInfoOption) &&
      canonicalInfoOption.value.type === "File" &&
      canonicalInfoOption.value.size === executableInfo.size &&
      (yield* digestExecutable(canonicalPath)) === executableDigest
    if (!canonicalValid) {
      const stagedPath = path.join(
        aliasRoot,
        `.runtime.${crypto.randomUUID()}.tmp`,
      )
      yield* Effect.gen(function* () {
        yield* fileSystem.copyFile(executablePath, stagedPath)
        yield* fileSystem.chmod(stagedPath, executableInfo.mode & 0o777)
        yield* firstRun(stagedPath, firstRunArguments)
        yield* fileSystem.rename(stagedPath, canonicalPath)
      }).pipe(
        Effect.onError(() =>
          fileSystem.remove(stagedPath, { force: true }).pipe(Effect.ignore),
        ),
      )
    }
    const canonicalInfo = yield* fileSystem.stat(canonicalPath)
    if (
      canonicalInfo.type !== "File" ||
      canonicalInfo.size !== executableInfo.size ||
      (yield* digestExecutable(canonicalPath)) !== executableDigest
    ) {
      return yield* Effect.fail(
        new Error(
          `Internal runtime executable ${canonicalPath} is not the expected executable copy.`,
        ),
      )
    }

    const isCanonicalLink = (info: typeof canonicalInfo) =>
      info.dev === canonicalInfo.dev &&
      Option.isSome(info.ino) &&
      Option.isSome(canonicalInfo.ino) &&
      info.ino.value === canonicalInfo.ino.value

    const linkCanonicalAlias = (aliasPath: string) =>
      fileSystem.link(canonicalPath, aliasPath).pipe(
        Effect.catch((error) =>
          fileSystem.stat(aliasPath).pipe(
            Effect.flatMap((info) =>
              isCanonicalLink(info) ? Effect.void : Effect.fail(error),
            ),
            Effect.catch(() => Effect.fail(error)),
          ),
        ),
      )

    const aliases: Partial<Record<RuntimeExecutableInternalMode, string>> = {}
    for (const mode of RuntimeExecutableInternalModeSchema.literals) {
      const name = INTERNAL_EXECUTABLE_NAMES[mode]
      const aliasPath = path.join(aliasRoot, name)
      const existingInfo = yield* fileSystem.stat(aliasPath).pipe(Effect.option)
      if (Option.isSome(existingInfo)) {
        if (isCanonicalLink(existingInfo.value)) {
          aliases[mode] = aliasPath
          continue
        }
        if (
          existingInfo.value.type !== "File" ||
          existingInfo.value.size !== canonicalInfo.size ||
          (yield* digestExecutable(aliasPath)) !== executableDigest
        ) {
          return yield* Effect.fail(
            new Error(
              `Internal runtime executable alias ${aliasPath} is not linked to the expected executable.`,
            ),
          )
        }
        yield* fileSystem.remove(aliasPath, { force: true })
        yield* linkCanonicalAlias(aliasPath)
        aliases[mode] = aliasPath
        continue
      }
      yield* linkCanonicalAlias(aliasPath)
      aliases[mode] = aliasPath
    }
    return { aliases, copy: canonicalPath } satisfies ExecutableCopies
  })
}

function executableIdentitySha256(
  identity: ReturnType<typeof currentRuntimeExecutableIdentity>,
): `sha256:${string}` {
  if (!identity.sha256.startsWith("sha256:")) {
    throw new Error("Runtime executable identity has no SHA-256 address.")
  }
  return `sha256:${identity.sha256.slice("sha256:".length)}`
}

export const DARWIN_CLOSED_RUNTIME_READ_PATHS = [
  "/System",
  "/System/Volumes/Preboot/Cryptexes/OS",
  "/usr/lib",
  "/usr/share",
  "/Library/Apple/System",
  "/Library/Filesystems/NetFSPlugins",
  "/Library/Preferences",
  "/etc",
  "/private/etc",
  "/private/var/db/DarwinDirectory/local/recordStore.data",
  "/private/var/db/dyld",
  "/private/var/db/timezone",
] as const

export function runtimeExecutableTranslationReadPaths(
  identity: Pick<
    RuntimeExecutablePlatformConfig["identity"],
    "platform" | "architecture"
  >,
) {
  if (identity.platform !== "darwin" || identity.architecture !== "x64")
    return Effect.succeed<ReadonlyArray<string>>([])
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const runtimePath = "/Library/Apple/usr/libexec/oah/libRosettaRuntime"
    return (yield* fileSystem.exists(runtimePath)) ? [runtimePath] : []
  })
}

export const runtimeExecutablePlatformConfig = Effect.gen(function* () {
  const executablePath = currentRuntimeExecutablePath()
  const compiled = isCompiledRuntimeExecutable()
  const identity = currentRuntimeExecutableIdentity()
  const path = yield* Path
  const fileSystem = yield* FileSystem
  const bubblewrap =
    identity.platform === "linux" &&
    (yield* fileSystem.exists("/usr/bin/bwrap"))
  const executableCopies = yield* runtimeExecutableInternalAliases(
    executablePath,
    compiled ? ["version"] : ["--version"],
    compiled ? executableIdentitySha256(identity) : undefined,
  )
  const internalExecutablePaths = executableCopies.aliases
  const translationReadPaths =
    yield* runtimeExecutableTranslationReadPaths(identity)
  const confinement = (runtimeReadPaths: ReadonlyArray<string>) =>
    process.platform === "darwin"
      ? {
          readOnlyNoNetworkConfinement: {
            kind: "darwin_sandbox" as const,
            executablePath: "/usr/bin/sandbox-exec",
            runtimeWritePaths: ["/dev/dtracehelper"],
            runtimeReadPaths: [
              ...new Set([
                ...DARWIN_CLOSED_RUNTIME_READ_PATHS,
                ...translationReadPaths,
                path.dirname(executablePath),
                ...Object.values(internalExecutablePaths).map((entry) =>
                  path.dirname(entry),
                ),
                ...runtimeReadPaths,
              ]),
            ].sort(),
          },
        }
      : bubblewrap
        ? {
            preparationConfinement: {
              kind: "linux_bubblewrap" as const,
              executablePath: "/usr/bin/bwrap",
              runtimeReadPaths: [
                ...new Set([
                  path.dirname(executablePath),
                  ...Object.values(internalExecutablePaths).map((entry) =>
                    path.dirname(entry),
                  ),
                  ...runtimeReadPaths,
                ]),
              ].sort(),
            },
          }
        : {}
  if (compiled) {
    return {
      kind: "compiled",
      executablePath,
      internalExecutablePaths,
      ...(executableCopies.copy === undefined
        ? {}
        : { executableCopyPath: executableCopies.copy }),
      identity,
      environment: {
        ...runtimeExecutableManagedPlatformEnvironment(),
        OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
          process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT?.trim() ||
          path.dirname(path.dirname(executablePath)),
      },
      ...confinement([]),
    } satisfies RuntimeExecutablePlatformConfig
  }
  const sourceEntrypoint =
    process.env.OUTER_RUNTIME_SOURCE_ENTRYPOINT?.trim() ||
    (yield* path.fromFileUrl(new URL("./entrypoint.ts", import.meta.url)))
  return {
    kind: "source",
    executablePath,
    internalExecutablePaths,
    sourceArgumentPrefix: ["--conditions=development", sourceEntrypoint],
    identity,
    environment: runtimeExecutableManagedPlatformEnvironment(),
    ...confinement([
      path.resolve(path.dirname(sourceEntrypoint), "../../../.."),
    ]),
  } satisfies RuntimeExecutablePlatformConfig
})

const IDLE_CHILD_COLLECTION_INTERVAL_MILLIS = "30000"

function runtimeExecutableManagedPlatformEnvironment() {
  return {
    HOME: process.env.HOME,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    LOGNAME: process.env.LOGNAME,
    PATH: process.env.PATH,
    SHELL: process.env.SHELL,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    TMPDIR: process.env.TMPDIR,
    TZ: process.env.TZ,
    USER: process.env.USER,
    // Execution cells are numerous, short-lived, and authority-scoped. Bun's
    // mini VM mode keeps each child from reserving a full JSC heap while the
    // Gateway, which runs without it, remains the durable state owner.
    BUN_JSC_forceMiniVMMode:
      process.env.BUN_JSC_forceMiniVMMode?.trim() || "true",
    BUN_GC_TIMER_INTERVAL: IDLE_CHILD_COLLECTION_INTERVAL_MILLIS,
    OUTER_RUNTIME_SOURCE_ENTRYPOINT:
      process.env.OUTER_RUNTIME_SOURCE_ENTRYPOINT,
    OUTER_PRODUCT_DISTRIBUTION_FILE:
      process.env.OUTER_PRODUCT_DISTRIBUTION_FILE,
    OUTER_PRODUCT_DISTRIBUTION_ROOT:
      process.env.OUTER_PRODUCT_DISTRIBUTION_ROOT,
    OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
      process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT,
  }
}

export const runtimeExecutablePlatformLayer = Layer.unwrap(
  Effect.gen(function* () {
    const [
      { runtimeExecutableLayer },
      { layer },
      { hostExecServersLayer },
      { hostExecServerPath },
      { placeError },
    ] = yield* Effect.promise(() =>
      Promise.all([
        import("@outer/services/runtime-executable/service"),
        import("@outer/utils/bun-services"),
        import("@outer/exec-server/host"),
        import("#outer/runtime-executable/runtime-target-resources"),
        import("@outer/services/place"),
      ]),
    )
    return Layer.mergeAll(
      Layer.unwrap(
        runtimeExecutablePlatformConfig.pipe(
          Effect.map(runtimeExecutableLayer),
        ),
      ),
      hostExecServersLayer(
        hostExecServerPath.pipe(
          Effect.mapError((cause) =>
            placeError({
              code: "profile_unavailable",
              message:
                "This computer's Gateway release carries no exec server for its places.",
              cause,
            }),
          ),
        ),
      ),
    ).pipe(Layer.provideMerge(layer))
  }),
).pipe(Layer.orDie)

export const currentRuntimeExecutable = Effect.gen(function* () {
  const { RuntimeExecutable } = yield* Effect.promise(
    () => import("@outer/services/runtime-executable/service"),
  )
  return yield* RuntimeExecutable
}).pipe(Effect.provide(runtimeExecutablePlatformLayer))
