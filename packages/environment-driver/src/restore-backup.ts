import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { driverError, type DriverLaunch } from "#environment-driver/contracts"
import { spawnDriverChild, waitForExit } from "#environment-driver/processes"

const BACKUP_MANIFEST = "snapshot-manifest.json"
const BACKUPS_KEPT = 2
const DRIVER_ENTRIES = new Set([
  "backups",
  "client",
  "copies",
  "front-entrance.json",
  "gateways",
  "home",
  "lost",
  "restored",
  "run",
  "secure-route-ca.pem",
  "sign-in.json",
  "sites",
  "tailnet.json",
  "tmp",
  "trusted-authorities.pem",
])

const decodeBackupManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ createdAt: Schema.String })),
)

export const backupFolder = (path: Path.Path, root: string) =>
  path.join(root, "backups")

export const restoredGatewayRoot = (path: Path.Path, root: string) =>
  path.join(root, "restored")

export const backupSchedule = (input: {
  readonly path: Path.Path
  readonly root: string
  readonly everySeconds: number | undefined
}) =>
  input.everySeconds === undefined
    ? {}
    : {
        OUTER_BACKUP_INTERVAL_MINUTES: String(input.everySeconds / 60),
        OUTER_BACKUP_RETAIN_COUNT: String(BACKUPS_KEPT),
        OUTER_BACKUP_ROOT: backupFolder(input.path, input.root),
      }

export const awaitBackupTakenAfter = (input: {
  readonly folder: string
  readonly after: string
  readonly timeoutMs: number
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (;;) {
      const names = yield* fs
        .readDirectory(input.folder)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      const newestFirst = names
        .filter((name) => name.startsWith("snapshot-"))
        .toSorted()
        .toReversed()
      for (const name of newestFirst) {
        const backup = path.join(input.folder, name)
        const manifest = yield* fs
          .readFileString(path.join(backup, BACKUP_MANIFEST))
          .pipe(Effect.flatMap(decodeBackupManifest), Effect.option)
        if (
          Option.exists(manifest, ({ createdAt }) => createdAt >= input.after)
        )
          return backup
      }
      yield* Effect.sleep("200 millis")
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${input.timeoutMs} millis`,
      orElse: () =>
        Effect.fail(
          driverError(
            "deadline_exceeded",
            "The Gateway took no backup before the deadline.",
          ),
        ),
    }),
  )

export const setAsideLostDisk = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const lost = path.join(root, "lost")
    yield* fs.makeDirectory(lost, { mode: 0o700 })
    const moved: Array<string> = []
    for (const name of (yield* fs.readDirectory(root)).toSorted()) {
      if (DRIVER_ENTRIES.has(name)) continue
      yield* fs.rename(path.join(root, name), path.join(lost, name))
      moved.push(name)
    }
    return moved
  }).pipe(
    Effect.mapError(() =>
      driverError(
        "operation_failed",
        "The stopped Gateway's data could not be set aside before the restore.",
      ),
    ),
  )

export const copyGatewayDisk = (input: {
  readonly from: string
  readonly to: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(input.to, { recursive: true, mode: 0o700 })
    const copied: Array<string> = []
    for (const name of (yield* fs.readDirectory(input.from)).toSorted()) {
      if (DRIVER_ENTRIES.has(name)) continue
      yield* fs.copy(path.join(input.from, name), path.join(input.to, name), {
        overwrite: true,
      })
      copied.push(name)
    }
    return copied
  }).pipe(
    Effect.mapError(() =>
      driverError(
        "operation_failed",
        "The stopped Gateway's data could not be copied to the other computer.",
      ),
    ),
  )

export const runRestoreCommand = (input: {
  readonly launch: DriverLaunch
  readonly backup: string
  readonly target: string
  readonly environment: Readonly<Record<string, string | undefined>>
}) =>
  Effect.gen(function* () {
    const child = yield* spawnDriverChild(
      input.launch,
      ["restore", input.backup, input.target],
      input.environment,
    )
    const chunks: Array<Buffer> = []
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk))
    child.stdin.end()
    const exitCode = yield* waitForExit(child)
    const output = Buffer.concat(chunks).toString("utf8").trim()
    if (exitCode !== 0)
      return yield* driverError(
        "operation_failed",
        `The restore command exited with ${exitCode}: ${output.slice(-4096)}`,
      )
    return output
  })
