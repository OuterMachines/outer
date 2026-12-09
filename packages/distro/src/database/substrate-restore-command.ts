import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Console, Effect, Layer, Schema } from "effect"
import {
  restoreSubstrateSnapshot,
  type SubstrateSnapshotRestoreResult,
} from "#outer/database/substrate-backup"

const RESTORE_USAGE = "Usage: outer restore <backup folder> <empty folder>"

const RestoreArgumentsSchema = Schema.Tuple([
  Schema.Trim.check(Schema.isMinLength(1)),
  Schema.Trim.check(Schema.isMinLength(1)),
])

export function substrateRestoreReport(
  restored: SubstrateSnapshotRestoreResult,
) {
  const updated =
    restored.updated === null
      ? ""
      : ` Updated its data from generation ${restored.updated.fromGeneration} to ${restored.updated.generation}.`
  return `Restored the backup ${restored.snapshotDir} into ${restored.targetRoot}; verified ${restored.verification.verifiedFiles} file(s), SQLite integrity ${restored.verification.sqliteIntegrity}.${updated} Start Outer on ${restored.targetRoot}: it starts as a new computer in the place of the one the backup was taken on, so pair your other computers with it again.`
}

export function runSubstrateRestoreCommand(args: ReadonlyArray<string>) {
  return Schema.decodeUnknownEffect(RestoreArgumentsSchema)(args).pipe(
    Effect.mapError(() => new Error(RESTORE_USAGE)),
    Effect.flatMap(([snapshotDir, targetRoot]) =>
      restoreSubstrateSnapshot({ snapshotDir, targetRoot }),
    ),
    Effect.flatMap((restored) => Console.log(substrateRestoreReport(restored))),
    Effect.catch((error) =>
      Console.error(`outer restore: ${error.message}`).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode = 1
          }),
        ),
      ),
    ),
    Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
  )
}
