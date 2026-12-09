import { outerPairedComputers } from "#outer/database/identity-auth-schema"
import { createHash } from "node:crypto"
import { OuterReleaseSchema } from "@outer/gate/contracts/computer-pairing"
import {
  ComputerPluginSetupEntrySchema,
  ComputerPlaceStatusSchema,
  ComputerSpaceVmSetupStatusSchema,
  ComputerTurnTakenSchema,
  ComputerTaskWebhookStatusSchema,
  ComputerStorageReportSchema,
  SpacePlaceRunningSchema,
} from "@outer/gate/contracts/computer-setup"
import { VmSetupStatusSchema } from "@outer/gate/contracts/vm-setup"
import { personRef } from "@outer/gate/contracts/context-identity"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNull } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { outerLeadObjects } from "#outer/lead/lead-schema"

const ComputerReportSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("release"),
    release: Schema.NullOr(OuterReleaseSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("storage"),
    report: Schema.NullOr(ComputerStorageReportSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("setup"),
    plugins: Schema.Array(ComputerPluginSetupEntrySchema),
    places: Schema.Array(ComputerPlaceStatusSchema),
    spaceSetups: Schema.Array(ComputerSpaceVmSetupStatusSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("work"),
    taskId: Schema.String,
    turns: Schema.Array(ComputerTurnTakenSchema),
    webhooks: Schema.Array(ComputerTaskWebhookStatusSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("vm"),
    spaceId: Schema.String,
    status: Schema.NullOr(VmSetupStatusSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("running"),
    spaceId: Schema.String,
    running: Schema.NullOr(SpacePlaceRunningSchema),
  }),
])
export type ComputerReport = typeof ComputerReportSchema.Type
export const ReportValueSchema = Schema.Struct({
  schema: Schema.Literal("computer-report.v1"),
  at: Schema.String,
  report: ComputerReportSchema,
})
export const reportPrefix = (computer: string) => `computer/${computer}/report-`
export const sourceDigest = (value: string) =>
  createHash("sha256").update(value).digest("hex")
export const taskReportPart = (id: string) => `work-${sourceDigest(id)}`
export const placeReportPart = (
  kind: "vm" | "running",
  space: string,
  place: string,
) => `${kind}-${sourceDigest(JSON.stringify([space, place]))}`
export const decodeReport = Schema.decodeUnknownOption(
  Schema.fromJsonString(ReportValueSchema),
)
export const readComputerReport = (
  personId: string,
  computerId: string,
  part: string,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ value: outerLeadObjects.valueJson })
      .from(outerLeadObjects)
      .innerJoin(
        outerPairedComputers,
        and(
          eq(outerPairedComputers.personId, personId),
          eq(outerPairedComputers.peerComputerId, computerId),
          eq(outerPairedComputers.status, "active"),
          isNull(outerPairedComputers.revokedAt),
        ),
      )
      .where(
        and(
          eq(outerLeadObjects.owner, leadOwnerId(personRef(personId))),
          eq(outerLeadObjects.key, reportPrefix(computerId) + part),
        ),
      )
      .get()
    return row === undefined
      ? undefined
      : Option.getOrUndefined(decodeReport(row.value))
  }).pipe(Effect.orElseSucceed(() => undefined))

type ReportWake = {
  readonly setup: () => Effect.Effect<void>
  readonly work: () => Effect.Effect<void>
}
const wakeOn = new WeakMap<object, ReportWake>()
export const installComputerReportWake = (
  key: SqliteGatewayDatabase["Service"]["db"],
  wake: ReportWake,
) =>
  Effect.acquireRelease(
    Effect.sync(() => wakeOn.set(key, wake)),
    () =>
      Effect.sync(() => {
        if (wakeOn.get(key) === wake) wakeOn.delete(key)
      }),
  )
export const wakeComputerReports = Effect.gen(function* () {
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  if (Option.isSome(database))
    yield* wakeOn.get(database.value.db)?.setup() ?? Effect.void
})

export function wakeComputerWorkReports(
  database: SqliteGatewayDatabase["Service"],
) {
  const wake = wakeOn.get(database.db)
  return wake === undefined
    ? Effect.void
    : afterSqliteTransactionCommit(
        wake.work(),
        database,
        "computer-work-reports",
      )
}
