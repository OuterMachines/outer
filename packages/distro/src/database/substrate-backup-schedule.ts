import type { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Cause, Clock, Duration, Effect, Option, Scope } from "effect"
import type { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as EffectLogger from "#outer/effect/logger"
import { OuterTelemetryService } from "#outer/telemetry/api"
import {
  pruneSubstrateSnapshots,
  type SubstrateDatabaseSnapshot,
  type SubstrateSnapshotRetentionResult,
  snapshotSubstrateDatabase,
} from "#outer/database/substrate-backup"
import {
  offsiteBackupScheduleConfigFromEnv,
  pruneOffsiteSubstrateSnapshots,
  recordOffsiteBackupFailure,
  type SubstrateOffsiteBackupRetentionResult,
  type SubstrateOffsiteBackupScheduleConfig,
  type SubstrateOffsiteBackupShipment,
  shipSubstrateSnapshotOffsite,
} from "#outer/database/substrate-backup-offsite"

const log = EffectLogger.create({ service: "substrate.backup.schedule" })

const OUTER_BACKUP_INTERVAL_MINUTES_ENV = "OUTER_BACKUP_INTERVAL_MINUTES"
const OUTER_BACKUP_RETAIN_COUNT_ENV = "OUTER_BACKUP_RETAIN_COUNT"
const DEFAULT_SUBSTRATE_BACKUP_RETAIN_COUNT = 24

type SubstrateBackupScheduleConfig = {
  readonly intervalMs: number
  readonly retainCount: number
  readonly offsite: SubstrateOffsiteBackupScheduleConfig | null
}

type SubstrateBackupSchedulePassResult =
  | {
      readonly status: "success"
      readonly snapshot: SubstrateDatabaseSnapshot
      readonly retention: SubstrateSnapshotRetentionResult
      readonly offsite?: {
        readonly shipment: SubstrateOffsiteBackupShipment
        readonly retention: SubstrateOffsiteBackupRetentionResult
      }
      readonly durationMs: number
    }
  | {
      readonly status: "failure"
      readonly stage: "snapshot" | "retention" | "offsite" | "offsite_retention"
      readonly error: string
      readonly durationMs: number
    }

type SubstrateBackupScheduleLogger = Pick<
  EffectLogger.Handle,
  "debug" | "error" | "info"
>

type BackupScheduleTelemetryProperties = {
  readonly source: "backup_schedule"
  readonly status: "start" | "success" | "failure"
  durationMs?: number
  reason?: string
}

function parsePositiveNumber(value: string | undefined): number | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function parsePositiveInteger(value: string | undefined): number | null {
  const parsed = parsePositiveNumber(value)
  if (parsed === null || !Number.isInteger(parsed)) return null
  return parsed
}

function substrateBackupScheduleConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SubstrateBackupScheduleConfig | null {
  const intervalMinutes = parsePositiveNumber(
    env[OUTER_BACKUP_INTERVAL_MINUTES_ENV],
  )
  if (intervalMinutes === null) return null
  return {
    intervalMs: Math.max(1, Math.round(intervalMinutes * 60_000)),
    retainCount:
      parsePositiveInteger(env[OUTER_BACKUP_RETAIN_COUNT_ENV]) ??
      DEFAULT_SUBSTRATE_BACKUP_RETAIN_COUNT,
    offsite: offsiteBackupScheduleConfigFromEnv(env),
  }
}

function captureBackupScheduleEvent(input: {
  readonly status: "start" | "success" | "failure"
  readonly durationMs?: number
  readonly reason?: string
}) {
  return Effect.gen(function* () {
    const telemetry = yield* Effect.serviceOption(OuterTelemetryService)
    if (Option.isNone(telemetry)) return
    const properties: BackupScheduleTelemetryProperties = {
      source: "backup_schedule",
      status: input.status,
    }
    if (input.durationMs !== undefined) properties.durationMs = input.durationMs
    if (input.reason) properties.reason = input.reason
    yield* telemetry.value
      .captureOperationalEvent({
        event: "substrate.backup.snapshot",
        properties,
      })
      .pipe(Effect.ignore)
  })
}

function runSubstrateBackupSchedulePass(input: {
  readonly retainCount: number
  readonly destinationDir?: string
  readonly offsite?: SubstrateOffsiteBackupScheduleConfig | null
  readonly logger?: SubstrateBackupScheduleLogger
}): Effect.Effect<
  SubstrateBackupSchedulePassResult,
  never,
  SqliteGatewayDatabase | FileSystem | Path
>
function runSubstrateBackupSchedulePass<R>(input: {
  readonly retainCount: number
  readonly destinationDir?: string
  readonly offsite?: SubstrateOffsiteBackupScheduleConfig | null
  readonly logger?: SubstrateBackupScheduleLogger
  readonly snapshot: (input?: {
    readonly destinationDir?: string
  }) => Effect.Effect<SubstrateDatabaseSnapshot, Error, R>
}): Effect.Effect<
  SubstrateBackupSchedulePassResult,
  never,
  R | FileSystem | Path
>
function runSubstrateBackupSchedulePass<R = never>(input: {
  readonly retainCount: number
  readonly destinationDir?: string
  readonly offsite?: SubstrateOffsiteBackupScheduleConfig | null
  readonly logger?: SubstrateBackupScheduleLogger
  readonly snapshot?: (input?: {
    readonly destinationDir?: string
  }) => Effect.Effect<SubstrateDatabaseSnapshot, Error, R>
}): Effect.Effect<
  SubstrateBackupSchedulePassResult,
  never,
  R | SqliteGatewayDatabase | FileSystem | Path
> {
  let stage: "snapshot" | "retention" | "offsite" | "offsite_retention" =
    "snapshot"
  let startedAt = 0
  const logger = input.logger ?? log
  const offsiteConfig = input.offsite ?? null
  const takeSnapshot = input.snapshot ?? snapshotSubstrateDatabase

  return Effect.gen(function* () {
    const path = yield* Path
    startedAt = yield* Clock.currentTimeMillis
    yield* logger.info("Scheduled substrate backup started", {
      retainCount: input.retainCount,
      offsiteConfigured: offsiteConfig !== null,
    })
    yield* captureBackupScheduleEvent({ status: "start" })

    const snapshot = yield* takeSnapshot(
      input.destinationDir ? { destinationDir: input.destinationDir } : {},
    )
    stage = "retention"
    const backupRoot = path.dirname(snapshot.snapshotDir)
    const retention = yield* pruneSubstrateSnapshots({
      backupRoot,
      retainCount: input.retainCount,
    })
    let offsite:
      | {
          readonly shipment: SubstrateOffsiteBackupShipment
          readonly retention: SubstrateOffsiteBackupRetentionResult
        }
      | undefined
    if (offsiteConfig) {
      stage = "offsite"
      const shipment = yield* shipSubstrateSnapshotOffsite({
        snapshot,
        config: offsiteConfig.config,
      })
      stage = "offsite_retention"
      const offsiteRetention = yield* pruneOffsiteSubstrateSnapshots({
        config: offsiteConfig.config,
        dailyRetainCount: offsiteConfig.dailyRetainCount,
        weeklyRetainCount: offsiteConfig.weeklyRetainCount,
      })
      offsite = {
        shipment,
        retention: offsiteRetention,
      }
    }
    const durationMs = (yield* Clock.currentTimeMillis) - startedAt
    yield* logger.info("Scheduled substrate backup completed", {
      snapshotDir: snapshot.snapshotDir,
      retained: retention.retained.length,
      pruned: retention.pruned.length,
      ...(offsite
        ? {
            offsiteSnapshotId: offsite.shipment.snapshotId,
            offsiteRetained: offsite.retention.retained.length,
            offsitePruned: offsite.retention.pruned.length,
          }
        : {}),
      durationMs,
    })
    yield* captureBackupScheduleEvent({ status: "success", durationMs })
    return {
      status: "success" as const,
      snapshot,
      retention,
      ...(offsite ? { offsite } : {}),
      durationMs,
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.gen(function* () {
            const durationMs = (yield* Clock.currentTimeMillis) - startedAt
            const message = Cause.pretty(cause)
            if (
              offsiteConfig &&
              (stage === "offsite" || stage === "offsite_retention")
            ) {
              yield* recordOffsiteBackupFailure({
                config: offsiteConfig.config,
                error: message,
              }).pipe(Effect.ignore)
            }
            yield* logger.error("Scheduled substrate backup failed", {
              stage,
              error: message,
            })
            yield* captureBackupScheduleEvent({
              status: "failure",
              durationMs,
              reason: stage,
            })
            return {
              status: "failure" as const,
              stage,
              error: message,
              durationMs,
            }
          }),
    ),
  )
}

function substrateBackupScheduleLoop(
  config: SubstrateBackupScheduleConfig,
): Effect.Effect<void, never, SqliteGatewayDatabase | FileSystem | Path> {
  return Effect.gen(function* () {
    yield* Effect.sleep(Duration.millis(config.intervalMs))
    yield* runSubstrateBackupSchedulePass({
      retainCount: config.retainCount,
      offsite: config.offsite,
    })
    yield* substrateBackupScheduleLoop(config)
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : log
            .error("Scheduled substrate backup loop failed", {
              cause: Cause.pretty(cause),
            })
            .pipe(Effect.andThen(substrateBackupScheduleLoop(config))),
    ),
  )
}

export function startSubstrateBackupSchedule(input?: {
  readonly config?: SubstrateBackupScheduleConfig | null
}): Effect.Effect<
  void,
  never,
  SqliteGatewayDatabase | FileSystem | Path | Scope.Scope
> {
  return Effect.gen(function* () {
    const config =
      input && "config" in input
        ? input.config
        : substrateBackupScheduleConfigFromEnv()
    if (!config) {
      yield* log.debug("Scheduled substrate backup disabled")
      return
    }
    yield* substrateBackupScheduleLoop(config).pipe(
      Effect.forkScoped({ startImmediately: true }),
      Effect.asVoid,
    )
    yield* log.info("Scheduled substrate backup loop started", {
      intervalMs: config.intervalMs,
      retainCount: config.retainCount,
      offsiteConfigured: config.offsite !== null,
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : log.error("Scheduled substrate backup startup failed", {
            cause: Cause.pretty(cause),
          }),
    ),
  )
}
