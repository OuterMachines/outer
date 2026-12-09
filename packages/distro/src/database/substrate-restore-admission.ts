import {
  ComputerIdSchema,
  type ComputerId,
} from "@outer/gate/contracts/computer-identity"
import { ComputerPairHandoverSchema } from "@outer/gate/contracts/computer-pairing"
import { COMPUTER_KEY_FILENAME } from "@outer/gate/substrate"
import { Data, Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

export const SUBSTRATE_RESTORE_PENDING_SCHEMA_VERSION =
  "substrate-restore-pending.v1" as const

export const SUBSTRATE_RESTORE_PENDING_FILENAME =
  "substrate.restore-pending.json"

export const SUBSTRATE_RESTORE_SOURCE_KEY_FILENAME =
  "substrate.restore-source-key.json"

export const SUBSTRATE_REPLACED_COMPUTER_FILENAME =
  "substrate.replaced-computer.json"

const SUBSTRATE_RESTORED_FROM_FILENAME = "substrate.restored-from.json"

const SUBSTRATE_RESTORE_HANDOVERS_FILENAME = "substrate.restore-handovers.json"

export const RestoreHandoverSchema = ComputerPairHandoverSchema
export type RestoreHandover = Schema.Schema.Type<typeof RestoreHandoverSchema>

const RestoreHandoversJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal("substrate-restore-handovers.v1"),
    handovers: Schema.Array(RestoreHandoverSchema),
  }),
)

export function readRestoreHandovers(substrateRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const handoversPath = path.join(
      substrateRoot,
      SUBSTRATE_RESTORE_HANDOVERS_FILENAME,
    )
    if (!(yield* fileSystem.exists(handoversPath))) return Option.none()
    return Option.some(
      (yield* Schema.decodeUnknownEffect(RestoreHandoversJsonSchema)(
        yield* fileSystem.readFileString(handoversPath),
      )).handovers,
    )
  })
}

export function writeRestoreHandovers(input: {
  readonly substrateRoot: string
  readonly handovers: ReadonlyArray<RestoreHandover>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const handoversPath = path.join(
      input.substrateRoot,
      SUBSTRATE_RESTORE_HANDOVERS_FILENAME,
    )
    if (input.handovers.length === 0) {
      yield* fileSystem.remove(handoversPath, { force: true })
      return
    }
    const partial = `${handoversPath}.partial`
    yield* fileSystem.writeFileString(
      partial,
      yield* Schema.encodeEffect(RestoreHandoversJsonSchema)({
        schemaVersion: "substrate-restore-handovers.v1",
        handovers: input.handovers,
      }),
      { mode: 0o600 },
    )
    yield* fileSystem.rename(partial, handoversPath)
  })
}

const ReplacedComputerJsonSchema = Schema.fromJsonString(
  Schema.Struct({ computerId: ComputerIdSchema }),
)

export function readReplacedComputer(substrateRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const replacedPath = path.join(
      substrateRoot,
      SUBSTRATE_REPLACED_COMPUTER_FILENAME,
    )
    if (!(yield* fileSystem.exists(replacedPath))) return Option.none()
    return Option.some(
      (yield* Schema.decodeUnknownEffect(ReplacedComputerJsonSchema)(
        yield* fileSystem.readFileString(replacedPath),
      )).computerId,
    )
  })
}

export function writeReplacedComputer(input: {
  readonly substrateRoot: string
  readonly computerId: ComputerId
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* fileSystem.writeFileString(
      path.join(input.substrateRoot, SUBSTRATE_REPLACED_COMPUTER_FILENAME),
      yield* Schema.encodeEffect(ReplacedComputerJsonSchema)({
        computerId: input.computerId,
      }),
    )
  })
}

const InstantSchema = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T/u),
)

const RestoredFromJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    computerId: ComputerIdSchema,
    backupTakenAt: Schema.optional(InstantSchema),
  }),
)

export function readRestoredFrom(substrateRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const restoredPath = path.join(
      substrateRoot,
      SUBSTRATE_RESTORED_FROM_FILENAME,
    )
    if (!(yield* fileSystem.exists(restoredPath))) return Option.none()
    return Option.some(
      yield* Schema.decodeUnknownEffect(RestoredFromJsonSchema)(
        yield* fileSystem.readFileString(restoredPath),
      ),
    )
  })
}

export function writeRestoredFrom(input: {
  readonly substrateRoot: string
  readonly computerId: ComputerId | undefined
  readonly backupTakenAt: string | undefined
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const restoredPath = path.join(
      input.substrateRoot,
      SUBSTRATE_RESTORED_FROM_FILENAME,
    )
    if (input.computerId === undefined) {
      yield* fileSystem.remove(restoredPath, { force: true })
      return
    }
    yield* fileSystem.writeFileString(
      restoredPath,
      yield* Schema.encodeEffect(RestoredFromJsonSchema)({
        computerId: input.computerId,
        ...(input.backupTakenAt === undefined
          ? {}
          : { backupTakenAt: input.backupTakenAt }),
      }),
    )
  })
}

const ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

export const SubstrateRestorePendingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SUBSTRATE_RESTORE_PENDING_SCHEMA_VERSION),
  state: Schema.Literal("recovery_required"),
  snapshotManifestSha256: ContentAddressSchema,
  currentSchemaIdentity: Schema.Struct({
    schemaId: Schema.NonEmptyString,
    generation: Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
    ),
    catalogFingerprint: ContentAddressSchema,
  }),
  sourceComputerId: Schema.optional(ComputerIdSchema),
  backupTakenAt: Schema.optional(InstantSchema),
  restoredAt: InstantSchema,
})

export type SubstrateRestorePending = Schema.Schema.Type<
  typeof SubstrateRestorePendingSchema
>

export class SubstrateRestoreAdmissionError extends Data.TaggedError(
  "SubstrateRestoreAdmissionError",
)<{
  readonly code:
    | "substrate_restore_recovery_required"
    | "substrate_restore_admission_unavailable"
    | "substrate_restore_same_computer"
  readonly message: string
}> {}

const pendingJsonSchema = Schema.fromJsonString(SubstrateRestorePendingSchema)

export function readSubstrateRestorePending(substrateRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const encoded = yield* fileSystem
      .readFileString(
        path.join(substrateRoot, SUBSTRATE_RESTORE_PENDING_FILENAME),
      )
      .pipe(
        Effect.catch((cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.fail(
                new SubstrateRestoreAdmissionError({
                  code: "substrate_restore_recovery_required",
                  message:
                    "Restored snapshot bytes require admitted Fleet recovery before runtime activation.",
                }),
              )
            : Effect.fail(
                new SubstrateRestoreAdmissionError({
                  code: "substrate_restore_admission_unavailable",
                  message:
                    "Restore admission could not be read before acquiring write authority.",
                }),
              ),
        ),
      )
    return yield* Schema.decodeUnknownEffect(pendingJsonSchema, {
      onExcessProperty: "error",
    })(encoded).pipe(
      Effect.mapError(
        () =>
          new SubstrateRestoreAdmissionError({
            code: "substrate_restore_admission_unavailable",
            message:
              "Restore admission is malformed; write authority remains refused.",
          }),
      ),
    )
  })
}

export function writeSubstrateRestorePending(input: {
  readonly targetRoot: string
  readonly pending: SubstrateRestorePending
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const encoded = yield* Schema.encodeEffect(pendingJsonSchema)(input.pending)
    const temporaryRoot = yield* fileSystem.makeTempDirectory({
      directory: input.targetRoot,
      prefix: ".restore-admission-",
    })
    const temporaryPath = path.join(temporaryRoot, "pending.json")
    yield* Effect.gen(function* () {
      yield* fileSystem.writeFileString(temporaryPath, encoded)
      yield* fileSystem.link(
        temporaryPath,
        path.join(input.targetRoot, SUBSTRATE_RESTORE_PENDING_FILENAME),
      )
    }).pipe(
      Effect.ensuring(
        fileSystem
          .remove(temporaryRoot, { recursive: true, force: true })
          .pipe(Effect.orDie),
      ),
    )
    return input.pending
  })
}

export function assertSubstrateRestoreAdmitted(substrateRoot: string) {
  return readSubstrateRestorePending(substrateRoot).pipe(
    Effect.matchEffect({
      onFailure: (cause) =>
        cause.code === "substrate_restore_recovery_required"
          ? Effect.void
          : Effect.fail(cause),
      onSuccess: () =>
        Effect.fail(
          new SubstrateRestoreAdmissionError({
            code: "substrate_restore_recovery_required",
            message:
              "Restored snapshot bytes require admitted Fleet recovery before runtime activation.",
          }),
        ),
    }),
  )
}

export const RestoredSourceKeySchema = Schema.Struct({
  computerId: ComputerIdSchema,
  keyId: Schema.NonEmptyString,
  publicKeyMultibase: Schema.NonEmptyString,
  privateKeyPkcs8Base64Url: Schema.NonEmptyString,
})

export const decodeRestoredSourceKey = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RestoredSourceKeySchema),
)

const restoreRefusal = (
  code: SubstrateRestoreAdmissionError["code"],
  message: string,
) => new SubstrateRestoreAdmissionError({ code, message })

function setAsideBackedUpComputerKey(input: {
  readonly substrateRoot: string
  readonly identityRoot: string
  readonly sourceComputerId: ComputerId | undefined
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const keyPath = path.join(input.identityRoot, COMPUTER_KEY_FILENAME)
    const sourceKeyPath = path.join(
      input.substrateRoot,
      SUBSTRATE_RESTORE_SOURCE_KEY_FILENAME,
    )
    if (
      (yield* fileSystem.exists(keyPath)) &&
      !(yield* fileSystem.exists(sourceKeyPath))
    ) {
      const held = yield* fileSystem
        .readFileString(keyPath)
        .pipe(Effect.flatMap(decodeRestoredSourceKey), Effect.option)
      if (
        input.sourceComputerId === undefined ||
        Option.exists(
          held,
          ({ computerId }) => computerId === input.sourceComputerId,
        )
      )
        yield* fileSystem.rename(keyPath, sourceKeyPath)
    }
    if (!(yield* fileSystem.exists(sourceKeyPath))) return Option.none()
    return yield* fileSystem
      .readFileString(sourceKeyPath)
      .pipe(Effect.flatMap(decodeRestoredSourceKey), Effect.option)
  }).pipe(
    Effect.mapError(() =>
      restoreRefusal(
        "substrate_restore_admission_unavailable",
        "The computer key of the computer the restored data was backed up from could not be set aside.",
      ),
    ),
  )
}

export function readRestoredSourceKey(substrateRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const sourceKeyPath = path.join(
      substrateRoot,
      SUBSTRATE_RESTORE_SOURCE_KEY_FILENAME,
    )
    if (!(yield* fileSystem.exists(sourceKeyPath))) return Option.none()
    return Option.some(
      yield* decodeRestoredSourceKey(
        yield* fileSystem.readFileString(sourceKeyPath),
      ),
    )
  })
}

export function refuseRestoreAsItsSourceComputer(input: {
  readonly substrateRoot: string
  readonly identityRoot: string
  readonly computerId: ComputerId
}) {
  return Effect.gen(function* () {
    const pending = yield* readSubstrateRestorePending(
      input.substrateRoot,
    ).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (cause) => cause.code === "substrate_restore_recovery_required",
        () => Effect.succeed(Option.none<SubstrateRestorePending>()),
      ),
    )
    if (Option.isNone(pending)) return Option.none()
    const sourceKey = yield* setAsideBackedUpComputerKey({
      substrateRoot: input.substrateRoot,
      identityRoot: input.identityRoot,
      sourceComputerId: pending.value.sourceComputerId,
    })
    const sourceComputerId =
      pending.value.sourceComputerId ??
      Option.getOrUndefined(
        Option.map(sourceKey, ({ computerId }) => computerId),
      )
    if (sourceComputerId === input.computerId)
      return yield* restoreRefusal(
        "substrate_restore_same_computer",
        `This data was restored from a backup of the computer ${sourceComputerId}, and this Gateway is set to start as that computer, with OUTER_COMPUTER_ID. A restored computer starts as a new computer, so nothing it signs can fork what ${sourceComputerId} signed: start it without OUTER_COMPUTER_ID, or with a computer id of its own.`,
      )
    return Option.some({
      restoredAt: pending.value.restoredAt,
      sourceComputerId: sourceComputerId ?? null,
      computerId: input.computerId,
    })
  })
}
