#!/usr/bin/env bun

import {
  acquireSubstrateLease,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import { sqliteStateStoreLayer } from "@outer/gate-adapters/sqlite"
import { BunFileSystem, BunPath, BunRuntime } from "@effect/platform-bun"
import { Console, Effect, Layer, Option, Schema } from "effect"
import { Path } from "effect/Path"
import { outerRuntimeRoots } from "#outer/runtime/services/plugin-runtime/runtime-paths"
import { secretStoreMigrateBackendOrFail } from "#outer/runtime/services/secret-store-service"
import {
  restoreSubstrateSnapshot,
  verifySubstrateSnapshot,
} from "#outer/database/substrate-backup"
import { substrateRestoreReport } from "#outer/database/substrate-restore-command"
import * as NodeCrypto from "@outer/utils/node-crypto"

const NonEmptyCliArg = Schema.Trim.check(Schema.isMinLength(1))

const SubstrateBackupRestoreCliAttempt = Schema.Struct({
  command: Schema.Literal("backup:restore"),
  snapshotDir: NonEmptyCliArg,
  targetRoot: NonEmptyCliArg,
})

const SubstrateBackupVerifyCliAttempt = Schema.Struct({
  command: Schema.Literal("backup:verify"),
  snapshotDir: NonEmptyCliArg,
  targetRoot: Schema.optional(NonEmptyCliArg),
})

const SecretStoreBackendMigrationCliAttempt = Schema.Struct({
  command: Schema.Literal("secret-store:migrate-backend"),
  from: Schema.Literal("macos-keychain"),
  to: Schema.Literal("encrypted-file"),
})

const CliError = Schema.Struct({
  code: Schema.optional(Schema.String),
  details: Schema.optional(Schema.Unknown),
  message: Schema.optional(Schema.String),
})

const decodeAttempt = Schema.decodeUnknownEffect(
  Schema.Union([
    SubstrateBackupRestoreCliAttempt,
    SubstrateBackupVerifyCliAttempt,
    SecretStoreBackendMigrationCliAttempt,
  ]),
)

const USAGE =
  "Usage: outer-substrate backup:restore <snapshotDir> <targetRoot>\n       outer-substrate backup:verify <snapshotDir> [--target-root=<restoredRoot>]\n       outer-substrate secret-store:migrate-backend [--from=macos-keychain] [--to=encrypted-file]"

const bunLayer = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

const secretStoreMigrationLayer = Layer.mergeAll(
  sqliteStateStoreLayer({}),
  NodeCrypto.layer,
  BunFileSystem.layer,
  BunPath.layer,
)

function flagValue(args: ReadonlyArray<string>, name: string): string | null {
  const prefix = `${name}=`
  const match = args.find((arg) => arg.startsWith(prefix))
  return match ? match.slice(prefix.length) : null
}

function cliError(error: unknown) {
  const decoded = Schema.decodeUnknownOption(CliError)(error)
  return Option.match(decoded, {
    onNone: () => ({
      code: "substrate_cli_error",
      details: undefined,
      message: String(error),
    }),
    onSome: ({ code, details, message }) => ({
      code: code ?? "substrate_cli_error",
      details,
      message: message ?? String(error),
    }),
  })
}

const program = Effect.gen(function* () {
  const args = process.argv.slice(2)
  const positional = args.filter((arg) => !arg.startsWith("--"))
  const invocation = yield* decodeAttempt({
    command: positional[0],
    snapshotDir: positional[1],
    targetRoot: positional[2] ?? flagValue(args, "--target-root") ?? undefined,
    from: flagValue(args, "--from") ?? "macos-keychain",
    to: flagValue(args, "--to") ?? "encrypted-file",
  }).pipe(
    Effect.mapError(() => ({
      code: "substrate_cli_usage",
      message: USAGE,
    })),
  )
  if (invocation.command === "secret-store:migrate-backend") {
    const report = yield* Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path
        const lease = yield* acquireSubstrateLease({
          substrateRoot: outerRuntimeRoots(path).root,
        })
        return yield* secretStoreMigrateBackendOrFail({
          from: invocation.from,
          to: invocation.to,
        }).pipe(Effect.provideService(SubstrateLeaseService, lease))
      }),
    ).pipe(Effect.provide(secretStoreMigrationLayer))
    yield* Console.log(
      `Migrated ${report.migrated} secret ref(s) from ${report.from} to ${report.to}; ${report.remaining} source ref(s) remain.`,
    )
    return
  }
  if (invocation.command === "backup:restore") {
    const restored = yield* restoreSubstrateSnapshot({
      snapshotDir: invocation.snapshotDir,
      targetRoot: invocation.targetRoot,
    }).pipe(Effect.provide(bunLayer))
    yield* Console.log(substrateRestoreReport(restored))
    return
  }
  const verification = yield* verifySubstrateSnapshot(
    invocation.targetRoot
      ? {
          snapshotDir: invocation.snapshotDir,
          restoredRoot: invocation.targetRoot,
        }
      : { snapshotDir: invocation.snapshotDir },
  ).pipe(Effect.provide(bunLayer))
  yield* Console.log(
    `Verified snapshot ${verification.snapshotDir} against ${verification.verifiedRoot}; ${verification.verifiedFiles} file(s), SQLite integrity ${verification.sqliteIntegrity}.`,
  )
})

BunRuntime.runMain(
  program.pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const failure = cliError(error)
        yield* Console.error(`${failure.code}: ${failure.message}`)
        const details = failure.details
        if (details) {
          yield* Console.error(JSON.stringify(details, null, 2))
        }
        return yield* Effect.fail(error)
      }),
    ),
  ),
)
