import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { RuntimePackGuestTargetSchema } from "@outer/gate/contracts/runtime-pack-supply-target"
import {
  VmSetupEgressReceiptSummarySchema,
  VmSetupFailedSectionSchema,
  VmSetupSectionRefSchema,
  VmSetupStateSchema,
  type VmSetupState,
} from "@outer/gate/contracts/vm-setup"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  PlaceHostValidatorBindingSchema,
  VmSetupArtifactIdentitySchema,
  type VmSetupArtifactIdentity,
} from "@outer/services/place"
import { and, eq, isNotNull } from "drizzle-orm"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import {
  outerSpaceVmSetupStatuses,
  outerVmSetupArtifactResolutions,
} from "#outer/database/ambient-execution-schema"

export class VmSetupRepositoryError extends Data.TaggedError(
  "VmSetupRepositoryError",
)<{
  readonly code: "invalid_script" | "invalid_record" | "io"
  readonly message: string
  readonly cause?: unknown
}> {}

export const VmSetupLaunchContextSchema = Schema.Struct({
  binding: PlaceHostValidatorBindingSchema,
  guestTarget: Schema.NullOr(RuntimePackGuestTargetSchema),
  placeId: Schema.NonEmptyString,
  ownerPrincipal: OwnerPrincipalRefSchema,
  personId: Schema.NonEmptyString,
  directNetwork: Schema.optionalKey(Schema.Boolean),
})
export type VmSetupLaunchContext = Schema.Schema.Type<
  typeof VmSetupLaunchContextSchema
>

export const SpaceVmSetupStatusRecordSchema = Schema.Struct({
  spaceId: Schema.NonEmptyString,
  placeId: Schema.NonEmptyString,
  state: VmSetupStateSchema,
  planDigest: Schema.NullOr(Schema.String),
  assembledDigest: Schema.NullOr(Schema.String),
  bootDigest: Schema.NullOr(Schema.String),
  sections: Schema.Array(VmSetupSectionRefSchema),
  failedSection: Schema.NullOr(VmSetupFailedSectionSchema),
  log: Schema.String,
  logTruncated: Schema.Boolean,
  egressReceipts: Schema.Array(VmSetupEgressReceiptSummarySchema),
  launchContext: Schema.NullOr(VmSetupLaunchContextSchema),
  builtAt: Schema.NullOr(Schema.String),
  snapshotRef: Schema.NullOr(Schema.NonEmptyString),
  updatedAt: Schema.String,
})
export type SpaceVmSetupStatusRecord = Schema.Schema.Type<
  typeof SpaceVmSetupStatusRecordSchema
>

export type VmSetupKey = {
  readonly spaceId: string
  readonly placeId: string
}

type VmSetupRepositoryApi = {
  readonly status: (
    key: VmSetupKey,
  ) => Effect.Effect<SpaceVmSetupStatusRecord | null, VmSetupRepositoryError>
  readonly putStatus: (
    record: SpaceVmSetupStatusRecord,
  ) => Effect.Effect<SpaceVmSetupStatusRecord, VmSetupRepositoryError>
  readonly statusesWithLaunchContext: Effect.Effect<
    ReadonlyArray<SpaceVmSetupStatusRecord>,
    VmSetupRepositoryError
  >
  readonly spaceStates: (spaceId: string) => Effect.Effect<
    ReadonlyArray<{
      readonly placeId: string
      readonly state: VmSetupState
      readonly builtAt: string | null
    }>,
    VmSetupRepositoryError
  >
  readonly recordArtifactResolution: (input: {
    readonly resolutionKey: string
    readonly artifact: VmSetupArtifactIdentity
    readonly resolvedAt: string
  }) => Effect.Effect<void, VmSetupRepositoryError>
  readonly artifactResolution: (
    resolutionKey: string,
  ) => Effect.Effect<VmSetupArtifactIdentity | null, VmSetupRepositoryError>
}

export class VmSetupRepository extends EffectContext.Service<
  VmSetupRepository,
  VmSetupRepositoryApi
>()("@outer/distro/VmSetupRepository") {}

const ioError = (message: string) => (cause: unknown) =>
  new VmSetupRepositoryError({ code: "io", message, cause })

const decodeRecord = Schema.decodeUnknownEffect(
  SpaceVmSetupStatusRecordSchema,
  { onExcessProperty: "error" },
)
const decodeArtifact = Schema.decodeUnknownEffect(
  VmSetupArtifactIdentitySchema,
  { onExcessProperty: "error" },
)
const parseJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
)

type StatusRow = typeof outerSpaceVmSetupStatuses.$inferSelect

const recordFromRow = (row: StatusRow) =>
  Effect.gen(function* () {
    const sections = yield* parseJson(row.sectionsJson)
    const failedSection =
      row.failedSectionJson === null
        ? null
        : yield* parseJson(row.failedSectionJson)
    const egressReceipts = yield* parseJson(row.egressReceiptsJson)
    const launchContext =
      row.launchContextJson === null
        ? null
        : yield* parseJson(row.launchContextJson)
    return yield* decodeRecord({
      spaceId: row.spaceId,
      placeId: row.placeId,
      state: row.state,
      planDigest: row.planDigest,
      assembledDigest: row.assembledDigest,
      bootDigest: row.bootDigest,
      sections,
      failedSection,
      log: row.log,
      logTruncated: row.logTruncated,
      egressReceipts,
      launchContext,
      builtAt: row.builtAt,
      snapshotRef: row.snapshotRef,
      updatedAt: row.updatedAt,
    })
  }).pipe(
    Effect.mapError(
      (cause) =>
        new VmSetupRepositoryError({
          code: "invalid_record",
          message: "Stored VM setup status is malformed.",
          cause,
        }),
    ),
  )

export const emptyVmSetupStatusRecord = (
  input: VmSetupKey & {
    readonly state?: VmSetupState
    readonly updatedAt: string
  },
): SpaceVmSetupStatusRecord => ({
  spaceId: input.spaceId,
  placeId: input.placeId,
  state: input.state ?? "none",
  planDigest: null,
  assembledDigest: null,
  bootDigest: null,
  sections: [],
  failedSection: null,
  log: "",
  logTruncated: false,
  egressReceipts: [],
  launchContext: null,
  builtAt: null,
  snapshotRef: null,
  updatedAt: input.updatedAt,
})

export const vmSetupRepositoryLayer = Layer.effect(
  VmSetupRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const status: VmSetupRepositoryApi["status"] = (key) =>
      database.db
        .select()
        .from(outerSpaceVmSetupStatuses)
        .where(
          and(
            eq(outerSpaceVmSetupStatuses.spaceId, key.spaceId),
            eq(outerSpaceVmSetupStatuses.placeId, key.placeId),
          ),
        )
        .get()
        .pipe(
          Effect.mapError(ioError("Space VM setup status lookup failed.")),
          Effect.flatMap((row) =>
            row ? recordFromRow(row) : Effect.succeed(null),
          ),
        )
    const putStatus: VmSetupRepositoryApi["putStatus"] = (record) =>
      Effect.gen(function* () {
        const decoded = yield* decodeRecord(record).pipe(
          Effect.mapError(
            (cause) =>
              new VmSetupRepositoryError({
                code: "invalid_record",
                message: "VM setup status violates its schema.",
                cause,
              }),
          ),
        )
        const values = {
          spaceId: decoded.spaceId,
          placeId: decoded.placeId,
          state: decoded.state,
          planDigest: decoded.planDigest,
          assembledDigest: decoded.assembledDigest,
          bootDigest: decoded.bootDigest,
          sectionsJson: JSON.stringify(decoded.sections),
          failedSectionJson:
            decoded.failedSection === null
              ? null
              : JSON.stringify(decoded.failedSection),
          log: decoded.log,
          logTruncated: decoded.logTruncated,
          egressReceiptsJson: JSON.stringify(decoded.egressReceipts),
          launchContextJson:
            decoded.launchContext === null
              ? null
              : JSON.stringify(decoded.launchContext),
          builtAt: decoded.builtAt,
          snapshotRef: decoded.snapshotRef,
          updatedAt: decoded.updatedAt,
        }
        yield* database.db
          .insert(outerSpaceVmSetupStatuses)
          .values(values)
          .onConflictDoUpdate({
            target: [
              outerSpaceVmSetupStatuses.spaceId,
              outerSpaceVmSetupStatuses.placeId,
            ],
            set: values,
          })
          .run()
          .pipe(
            Effect.mapError(
              ioError("Space VM setup status could not be saved."),
            ),
          )
        return decoded
      })
    const spaceStates: VmSetupRepositoryApi["spaceStates"] = (spaceId) =>
      database.db
        .select({
          placeId: outerSpaceVmSetupStatuses.placeId,
          state: outerSpaceVmSetupStatuses.state,
          builtAt: outerSpaceVmSetupStatuses.builtAt,
        })
        .from(outerSpaceVmSetupStatuses)
        .where(eq(outerSpaceVmSetupStatuses.spaceId, spaceId))
        .all()
        .pipe(
          Effect.mapError(
            ioError("The Space's VM setup states could not be listed."),
          ),
          Effect.flatMap((rows) =>
            Effect.forEach(rows, (row) =>
              Schema.decodeUnknownEffect(VmSetupStateSchema)(row.state).pipe(
                Effect.map((state) => ({ ...row, state })),
                Effect.mapError(
                  (cause) =>
                    new VmSetupRepositoryError({
                      code: "invalid_record",
                      message: "A Space VM setup state is not one it can be.",
                      cause,
                    }),
                ),
              ),
            ),
          ),
        )
    const statusesWithLaunchContext: VmSetupRepositoryApi["statusesWithLaunchContext"] =
      database.db
        .select()
        .from(outerSpaceVmSetupStatuses)
        .where(isNotNull(outerSpaceVmSetupStatuses.launchContextJson))
        .all()
        .pipe(
          Effect.mapError(
            ioError("Space VM setup statuses could not be listed."),
          ),
          Effect.flatMap((rows) => Effect.forEach(rows, recordFromRow)),
        )
    const recordArtifactResolution: VmSetupRepositoryApi["recordArtifactResolution"] =
      (input) =>
        Effect.gen(function* () {
          const artifact = yield* decodeArtifact(input.artifact).pipe(
            Effect.mapError(
              (cause) =>
                new VmSetupRepositoryError({
                  code: "invalid_record",
                  message: "VM setup artifact resolution violates its schema.",
                  cause,
                }),
            ),
          )
          const values = {
            resolutionKey: input.resolutionKey,
            artifactJson: JSON.stringify(artifact),
            resolvedAt: input.resolvedAt,
          }
          yield* database.db
            .insert(outerVmSetupArtifactResolutions)
            .values(values)
            .onConflictDoUpdate({
              target: outerVmSetupArtifactResolutions.resolutionKey,
              set: values,
            })
            .run()
            .pipe(
              Effect.mapError(
                ioError("VM setup artifact resolution could not be saved."),
              ),
            )
        })
    const artifactResolution: VmSetupRepositoryApi["artifactResolution"] = (
      resolutionKey,
    ) =>
      database.db
        .select()
        .from(outerVmSetupArtifactResolutions)
        .where(eq(outerVmSetupArtifactResolutions.resolutionKey, resolutionKey))
        .get()
        .pipe(
          Effect.mapError(
            ioError("VM setup artifact resolution lookup failed."),
          ),
          Effect.flatMap((row) =>
            row
              ? parseJson(row.artifactJson).pipe(
                  Effect.flatMap(decodeArtifact),
                  Effect.mapError(
                    (cause) =>
                      new VmSetupRepositoryError({
                        code: "invalid_record",
                        message:
                          "Stored VM setup artifact resolution is malformed.",
                        cause,
                      }),
                  ),
                )
              : Effect.succeed(null),
          ),
        )
    return VmSetupRepository.of({
      status,
      putStatus,
      statusesWithLaunchContext,
      spaceStates,
      recordArtifactResolution,
      artifactResolution,
    })
  }),
)
